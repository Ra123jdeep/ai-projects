"""Tests for Phase 1 of RAG Lab (no network, no model downloads)."""
import json
from pathlib import Path
import numpy as np
import pytest

from rag.chunking import chunk_documents
from rag.config import PipelineConfig, load_configs
from rag.embed import TfidfEmbedder
from rag.index import VectorIndex, reciprocal_rank_fusion
from rag.loader import load_documents
from rag.pipeline import RAG, build_pipeline
from scripts.run_experiments import run_experiments, validate_sources_md


class FakeDenseEmbedder:
    """Deterministic unit-norm dense embedder for offline tests."""

    name = "dense:fake-mini"

    def fit(self, texts):
        pass

    def encode(self, texts):
        vecs = []
        for t in texts:
            low = t.lower()
            v = np.array(
                [
                    1.0 if ("leave" in low or "annual" in low) else 0.1,
                    1.0 if ("remote" in low or "home" in low) else 0.1,
                    1.0 if ("travel" in low or "hotel" in low) else 0.1,
                    0.5,
                ],
                dtype=np.float32,
            )
            v = v / np.linalg.norm(v)
            vecs.append(v)
        return np.vstack(vecs)


def test_pipeline_config_defaults_and_parsing(tmp_path):
    cfg = PipelineConfig()
    assert cfg.chunking == "fixed"
    assert cfg.chunk_size == 120
    assert cfg.overlap == 20
    assert cfg.retriever == "tfidf"
    assert cfg.top_k == 3
    assert cfg.source_filter is None

    cfg_file = tmp_path / "configs.json"
    cfg_file.write_text(
        json.dumps([
            {
                "name": "heading_hybrid",
                "chunking": "by_heading",
                "chunk_size": 50,
                "overlap": 10,
                "retriever": "hybrid:all-MiniLM-L6-v2",
                "top_k": 5,
                "source_filter": "remote_work.txt",
            }
        ]),
        encoding="utf-8",
    )
    loaded = load_configs(cfg_file)
    assert len(loaded) == 1
    assert loaded[0].chunking == "by_heading"
    assert loaded[0].retriever == "hybrid:all-MiniLM-L6-v2"
    assert loaded[0].source_filter == "remote_work.txt"

    with pytest.raises(ValueError):
        PipelineConfig(chunking="semantic")
    with pytest.raises(ValueError):
        PipelineConfig(retriever="bm25")


def test_by_heading_chunking_metadata_and_size_cap():
    sample_doc = {
        "doc_id": "sample.md",
        "text": (
            "# Overview\n"
            "Short intro sentence.\n\n"
            "## Allowances\n"
            + " ".join(f"word{i}" for i in range(35))
        ),
    }
    chunks = chunk_documents([sample_doc], size=15, overlap=3, strategy="by_heading")
    assert len(chunks) >= 3
    assert chunks[0]["doc_id"] == "sample.md"
    assert chunks[0]["section_heading"] == "Overview"
    assert chunks[0]["position"] == 0
    assert chunks[1]["section_heading"] == "Allowances"
    assert chunks[1]["position"] == 1
    for c in chunks:
        assert len(c["text"].split()) <= 15


def test_rrf_math_k60():
    c1 = {"doc_id": "a.txt", "chunk_id": 0, "text": "one"}
    c2 = {"doc_id": "b.txt", "chunk_id": 0, "text": "two"}
    fused = reciprocal_rank_fusion([[c1, c2], [c2, c1]], k=60)
    expected = pytest.approx(1.0 / 61.0 + 1.0 / 62.0)
    assert fused[0]["score"] == expected
    assert fused[1]["score"] == expected


def test_metadata_source_filter_with_fake_dense_and_hybrid():
    docs_dir = Path(__file__).resolve().parent.parent / "data" / "docs"
    cfg = PipelineConfig(
        name="filtered_hybrid",
        chunking="by_heading",
        chunk_size=60,
        overlap=15,
        retriever="hybrid:fake-mini",
        top_k=3,
        source_filter="remote_work.txt",
    )
    rag = build_pipeline(docs_dir, cfg, dense_embedder=FakeDenseEmbedder())
    hits = rag.retrieve("annual leave days")
    assert len(hits) > 0
    assert all(h["doc_id"] == "remote_work.txt" for h in hits)
    assert all("section_heading" in h and "position" in h for h in hits)


def test_refuses_second_held_out_run_and_missing_sources_md(tmp_path):
    root = Path(__file__).resolve().parent.parent
    docs_dir = root / "data" / "docs"
    questions_path = root / "data" / "testset.jsonl"
    held_out_path = root / "data" / "held_out.jsonl"
    cfg_path = root / "configs" / "experiments.json"
    sources_path = root / "SOURCES.md"

    # Missing SOURCES.md refusal
    with pytest.raises(FileNotFoundError, match="SOURCES.md"):
        validate_sources_md(tmp_path / "MISSING_SOURCES.md", docs_dir)

    # Fewer rows than documents refusal
    bad_sources = tmp_path / "SOURCES.md"
    bad_sources.write_text("| Document | Source | Licence |\n| --- | --- | --- |\n| a.txt | x | y |\n", encoding="utf-8")
    with pytest.raises(ValueError, match="document row"):
        validate_sources_md(bad_sources, docs_dir)

    # First held-out run succeeds, second run with same config hash is refused
    out_dir = tmp_path / "results"
    ledger = tmp_path / "ledger.json"
    saved = run_experiments(
        configs_path=cfg_path,
        docs_dir=docs_dir,
        questions_path=questions_path,
        out_dir=out_dir,
        sources_path=sources_path,
        held_out_path=held_out_path,
        ledger_path=ledger,
    )
    assert len(saved) == 2

    with pytest.raises(RuntimeError, match="Refusing to run held-out split twice"):
        run_experiments(
            configs_path=cfg_path,
            docs_dir=docs_dir,
            questions_path=questions_path,
            out_dir=out_dir,
            sources_path=sources_path,
            held_out_path=held_out_path,
            ledger_path=ledger,
        )


def test_default_pipeline_matches_vector_index_on_testset():
    root = Path(__file__).resolve().parent.parent
    docs_dir = root / "data" / "docs"
    testset = [
        json.loads(line)
        for line in (root / "data" / "testset.jsonl").read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]

    default_rag = RAG(docs_dir)
    docs = load_documents(docs_dir)
    raw_chunks = chunk_documents(docs, size=120, overlap=20)
    direct_index = VectorIndex(TfidfEmbedder(), raw_chunks)

    for item in testset:
        q = item["question"]
        got = default_rag.retrieve(q, k=3)
        expected = direct_index.search(q, k=3)
        assert [(h["doc_id"], h["chunk_id"], h["text"], round(h["score"], 6)) for h in got] == [
            (h["doc_id"], h["chunk_id"], h["text"], round(h["score"], 6)) for h in expected
        ]
