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

    # First held-out run succeeds with --final and FINAL_CONFIGS.txt, second run refused
    out_dir = tmp_path / "results"
    ledger = tmp_path / "ledger.json"
    final_configs = root / "FINAL_CONFIGS.txt"

    # Without --final, held-out is refused
    with pytest.raises(RuntimeError, match="--final"):
        run_experiments(
            configs_path=cfg_path,
            docs_dir=docs_dir,
            questions_path=questions_path,
            out_dir=out_dir,
            sources_path=sources_path,
            held_out_path=held_out_path,
            final=False,
            final_configs_path=final_configs,
            ledger_path=ledger,
        )

    # Config not listed in FINAL_CONFIGS.txt is refused
    unlisted_cfg = tmp_path / "unlisted.json"
    unlisted_cfg.write_text(cfg_path.read_text(encoding="utf-8"), encoding="utf-8")
    with pytest.raises(ValueError, match="not listed in"):
        run_experiments(
            configs_path=unlisted_cfg,
            docs_dir=docs_dir,
            questions_path=questions_path,
            out_dir=out_dir,
            sources_path=sources_path,
            held_out_path=held_out_path,
            final=True,
            final_configs_path=final_configs,
            ledger_path=ledger,
        )

    saved = run_experiments(
        configs_path=cfg_path,
        docs_dir=docs_dir,
        questions_path=questions_path,
        out_dir=out_dir,
        sources_path=sources_path,
        held_out_path=held_out_path,
        final=True,
        final_configs_path=final_configs,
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
            final=True,
            final_configs_path=final_configs,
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


class FakeCrossEncoder:
    """Fake cross-encoder that scores chunks higher when they mention 'sick leave'."""

    def rerank(self, query: str, candidates: list[dict], top_k: int) -> list[dict]:
        scored = []
        for idx, c in enumerate(candidates):
            score = 10.0 if "sick leave" in c["text"].lower() else 1.0
            scored.append((score, idx, {**c, "retrieval_score": c["score"], "score": score}))
        scored.sort(key=lambda item: (-item[0], item[1]))
        return [item[2] for item in scored[:top_k]]


def test_rerank_config_validation_reordering_and_off_matches_default():
    docs_dir = Path(__file__).resolve().parent.parent / "data" / "docs"

    with pytest.raises(ValueError, match="candidates >= top_k"):
        PipelineConfig(
            rerank={"model": "cross-encoder/ms-marco-MiniLM-L-6-v2", "candidates": 2, "top_k": 5}
        )

    # Rerank off matches default output exactly
    off_rag = build_pipeline(docs_dir, PipelineConfig())
    default_rag = RAG(docs_dir)
    assert off_rag.retrieve("annual leave") == default_rag.retrieve("annual leave")

    # Fake cross-encoder reorders candidates
    rerank_cfg = PipelineConfig(
        name="reranked",
        chunking="fixed",
        chunk_size=60,
        overlap=15,
        retriever="tfidf",
        top_k=2,
        rerank={"model": "fake-cross-encoder", "candidates": 6, "top_k": 2},
    )
    rerank_rag = build_pipeline(docs_dir, rerank_cfg, reranker=FakeCrossEncoder())
    hits = rerank_rag.retrieve("leave policy")
    assert len(hits) == 2
    assert "sick leave" in hits[0]["text"].lower()
    assert "retrieval_score" in hits[0]


def test_latency_fields_followup_modes_and_placeholder_refusal(tmp_path):
    root = Path(__file__).resolve().parent.parent
    docs_dir = root / "data" / "docs"
    sources_path = root / "SOURCES.md"
    cfg_path = root / "configs" / "experiments.json"

    # Placeholder evidence in followups_build.jsonl must refuse to run
    with pytest.raises(ValueError, match="TODO"):
        run_experiments(
            configs_path=cfg_path,
            docs_dir=docs_dir,
            questions_path=root / "data" / "followups_build.jsonl",
            out_dir=tmp_path / "out_todo",
            sources_path=sources_path,
        )

    # Follow-up modes (a), (b), (c) on a small fixture with real evidence
    fixture_followups = tmp_path / "followups_fixture.jsonl"
    fixture_followups.write_text(
        "\n".join([
            json.dumps({
                "conversation": ["How many days of paid annual leave do full-time employees receive?"],
                "follow_up": "and for sick leave?",
                "rewritten": "How many days of paid sick leave do full-time employees receive?",
                "evidence": "10 days of paid sick leave",
                "answerable": True,
            }),
            json.dumps({
                "conversation": ["What is the travel meal allowance?"],
                "follow_up": "what about dental braces?",
                "rewritten": "Does Northwind pay for dental braces?",
                "evidence": "",
                "answerable": False,
            }),
        ]),
        encoding="utf-8",
    )

    out_dir = tmp_path / "out_followups"
    saved = run_experiments(
        configs_path=cfg_path,
        docs_dir=docs_dir,
        questions_path=fixture_followups,
        out_dir=out_dir,
        sources_path=sources_path,
    )
    assert len(saved) == 1
    payload = json.loads(saved[0].read_text(encoding="utf-8"))
    assert payload["is_followup"] is True
    assert "upper bound written by a person" in payload["note"]
    first_row = payload["results"][0]
    assert set(first_row["followup_modes"].keys()) == {"raw", "prepended", "human_rewritten"}
    assert "median" in first_row["metrics"]["latency_ms"]
    assert "p95" in first_row["metrics"]["latency_ms"]


def test_calibration_sweep_tie_overlap_json_and_heldout_guard(tmp_path):
    from rag.generate import MIN_RETRIEVAL_SCORE, MIN_WEIGHTED_OVERLAP
    from scripts.calibrate_idk import (
        SCORE_GRID,
        compute_group_gap,
        evaluate_threshold,
        load_calibration_questions,
        run_calibration,
        run_held_out_calibration,
        select_threshold,
    )

    # App thresholds must remain untouched
    assert MIN_RETRIEVAL_SCORE == 0.15
    assert MIN_WEIGHTED_OVERLAP == 0.35

    # Missing key_fact and TODO placeholder refused
    missing_kf = tmp_path / "missing_kf.jsonl"
    missing_kf.write_text(
        json.dumps({"question": "Q?", "evidence": "ev", "answerable": True}) + "\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="missing 'key_fact'"):
        load_calibration_questions(missing_kf)

    todo_kf = tmp_path / "todo_kf.jsonl"
    todo_kf.write_text(
        json.dumps({"question": "Q?", "evidence": "ev", "key_fact": "TODO", "answerable": True}) + "\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="TODO"):
        load_calibration_questions(todo_kf)

    # Sweep counts, tie rule (higher threshold wins), and overlap detection
    records = [
        {"question": "a1", "answerable": True, "best_score": 0.40},
        {"question": "a2", "answerable": True, "best_score": 0.30},
        {"question": "u1", "answerable": False, "best_score": 0.20},
        {"question": "u2", "answerable": False, "best_score": 0.10},
    ]
    sweep = [evaluate_threshold(records, t) for t in SCORE_GRID]
    # Both 0.25 and 0.30 get 4/4; tie rule picks higher threshold (0.30)
    assert select_threshold(sweep) == 0.30
    gap_no_overlap = compute_group_gap(records)
    assert gap_no_overlap["overlaps"] is False
    assert gap_no_overlap["smallest_gap"] == pytest.approx(0.10)

    overlap_records = [
        {"question": "a1", "answerable": True, "best_score": 0.20},
        {"question": "u1", "answerable": False, "best_score": 0.25},
    ]
    assert compute_group_gap(overlap_records)["overlaps"] is True

    # Full run_calibration writes calibration.json and held-out refuses second run
    root = Path(__file__).resolve().parent.parent
    docs_dir = root / "data" / "docs"
    build_q = tmp_path / "build_cal.jsonl"
    build_q.write_text(
        "\n".join([
            json.dumps({
                "question": "How many days per month does annual leave accrue?",
                "evidence": "2 days per completed month",
                "key_fact": "2 days",
                "answerable": True,
            }),
            json.dumps({
                "question": "Does Northwind offer gym membership reimbursement?",
                "evidence": "",
                "key_fact": "",
                "answerable": False,
            }),
        ]),
        encoding="utf-8",
    )
    cal_path = tmp_path / "results" / "calibration.json"
    payload = run_calibration(questions_path=build_q, docs_dir=docs_dir, out_path=cal_path)
    assert cal_path.exists()
    saved_cal = json.loads(cal_path.read_text(encoding="utf-8"))
    assert saved_cal["chosen_threshold"] == payload["chosen_threshold"]
    assert "rule" in saved_cal and "questions_hash" in saved_cal
    assert "answer_checks" in saved_cal

    ledger = tmp_path / "results" / "cal_ledger.json"
    ho_res = run_held_out_calibration(
        held_out_path=build_q,
        docs_dir=docs_dir,
        calibration_path=cal_path,
        ledger_path=ledger,
    )
    assert ho_res["frozen_threshold"] == saved_cal["chosen_threshold"]

    with pytest.raises(RuntimeError, match="Refusing to run held-out calibration check twice"):
        run_held_out_calibration(
            held_out_path=build_q,
            docs_dir=docs_dir,
            calibration_path=cal_path,
            ledger_path=ledger,
        )
