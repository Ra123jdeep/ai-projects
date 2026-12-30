import sys
import numpy as np
import pytest
from fastapi.testclient import TestClient

from rag.chunking import chunk_words
from rag.evaluate import evaluate, load_testset
from rag.generate import extractive_answer
from rag.index import HybridIndex, VectorIndex, reciprocal_rank_fusion
from rag.metrics import faithfulness, first_hit_rank, hit_rate_at_k, mrr
from rag.pipeline import RAG


def test_chunking_overlap_and_coverage():
    text = " ".join(str(i) for i in range(100))
    chunks = chunk_words(text, size=30, overlap=10)
    assert chunks[0].split()[-10:] == chunks[1].split()[:10]
    assert chunks[-1].split()[-1] == "99"
    with pytest.raises(ValueError):
        chunk_words(text, size=10, overlap=10)


def test_metrics():
    chunks = [{"text": "nothing here"}, {"text": "The limit is 24 hours."}]
    assert first_hit_rank(chunks, "limit is 24 hours") == 2
    assert first_hit_rank(chunks, "missing") is None
    assert hit_rate_at_k([1, 2, None], 1) == pytest.approx(1 / 3)
    assert mrr([1, 2, None]) == pytest.approx(0.5)
    assert faithfulness("finance director approves", ["the finance director approves claims"]) == 1.0
    assert faithfulness("purple elephants", ["finance director"]) == 0.0


@pytest.fixture(scope="module")
def rag():
    return RAG("data/docs", chunk_size=60, overlap=15, generator="extractive")


def test_retrieval_quality_floor(rag):
    r = evaluate(rag, load_testset("data/testset.jsonl"))
    assert r["hit@3"] >= 0.8, r
    assert r["faithfulness"] >= 0.9, r


def test_answers_a_question(rag):
    out = rag.ask("Who must approve claims above 200,000 rupees?")
    assert "finance director" in out["answer"].lower()
    assert out["sources"][0]["doc_id"] == "travel_expenses.txt"


def test_unknown_question_says_idk(rag):
    assert rag.ask("zzz qqq xxx")["answer"] == "I don't know."
    assert rag.ask("Does the company cover dental braces and orthodontics?")["answer"] == "I don't know."
    assert rag.ask("Are pets allowed in the Bengaluru office?")["answer"] == "I don't know."


def test_extractive_dedup_and_skips_title_fragments():
    contexts = [
        "Northwind Remote Work Policy. Employees may work remotely up to 3 days per week.",
        "Employees may work remotely up to 3 days per week. Core hours are 11:00 to 15:00."
    ]
    ans = extractive_answer("How many days can employees work remotely?", contexts)
    assert "Northwind Remote Work Policy" not in ans
    assert ans.count("Employees may work remotely up to 3 days per week.") == 1


def test_api(monkeypatch):
    monkeypatch.setenv("DOCS_DIR", "data/docs")
    import app as app_module
    app_module.get_rag.cache_clear()
    client = TestClient(app_module.app)
    assert client.get("/health").json()["status"] == "ok"
    r = client.post("/ask", json={"question": "What is the home office allowance?"}).json()
    assert "25,000" in r["answer"] and r["sources"]


def test_rrf_math_ties_and_missing_chunks():
    c_both = {"doc_id": "a.txt", "chunk_id": 0, "text": "Appears high in both"}
    c_only_one = {"doc_id": "b.txt", "chunk_id": 0, "text": "Rank 1 in list 1 only"}
    c_missing_from_one = {"doc_id": "c.txt", "chunk_id": 1, "text": "Only in list 2"}
    c_tie = {"doc_id": "a.txt", "chunk_id": 1, "text": "Tied with c_missing_from_one"}

    # c_both is rank 2 in list1 and rank 2 in list2 -> 2/(60+2) = 0.032258
    # c_only_one is rank 1 in list1 only -> 1/(60+1) = 0.016393
    list1 = [c_only_one, c_both, c_tie]
    list2 = [c_missing_from_one, c_both]
    fused = reciprocal_rank_fusion([list1, list2], k=60)

    assert fused[0]["doc_id"] == "a.txt" and fused[0]["chunk_id"] == 0
    assert fused[0]["score"] == pytest.approx(2.0 / 62.0)
    # Chunk missing from list1 (c_missing_from_one, rank 1 in list2) is still included
    keys = [(c["doc_id"], c["chunk_id"]) for c in fused]
    assert ("c.txt", 1) in keys
    assert ("a.txt", 1) in keys
    # Tie handling is deterministic (b.txt:0 > c.txt:1 because 1/61 == 1/61 and b.txt < c.txt)
    assert keys.index(("b.txt", 0)) < keys.index(("c.txt", 1))


class _FakeDenseEmbedder:
    name = "fake-dense"

    def fit(self, texts):
        pass

    def encode(self, texts):
        # Simple 2D bag-of-keywords embedding for deterministic offline testing
        vecs = np.zeros((len(texts), 2), dtype=np.float32)
        for i, t in enumerate(texts):
            low = t.lower()
            vecs[i, 0] = 1.0 if "leave" in low else 0.1
            vecs[i, 1] = 1.0 if "hotel" in low else 0.1
            vecs[i] /= np.linalg.norm(vecs[i])
        return vecs


def test_hybrid_index_returns_same_shape_as_vector_index():
    chunks = [
        {"doc_id": "leave.txt", "chunk_id": 0, "text": "Annual leave is 24 days."},
        {"doc_id": "travel.txt", "chunk_id": 0, "text": "Hotel cap is 8000 rupees."},
    ]
    vec_hits = VectorIndex(_FakeDenseEmbedder(), chunks).search("annual leave", k=2)
    hyb_hits = HybridIndex(_FakeDenseEmbedder(), chunks).search("annual leave", k=2)

    assert len(hyb_hits) == 2
    assert set(hyb_hits[0].keys()) == set(vec_hits[0].keys())
    assert hyb_hits[0]["doc_id"] == "leave.txt"


def test_hybrid_missing_sentence_transformers_raises_clear_error(monkeypatch):
    monkeypatch.setitem(sys.modules, "sentence_transformers", None)
    with pytest.raises(ImportError, match="sentence-transformers"):
        RAG("data/docs", chunk_size=60, overlap=15, embedder="hybrid:all-MiniLM-L6-v2")
