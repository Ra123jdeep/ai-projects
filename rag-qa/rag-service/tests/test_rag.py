import pytest
from fastapi.testclient import TestClient

from rag.chunking import chunk_words
from rag.evaluate import evaluate, load_testset
from rag.generate import extractive_answer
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
