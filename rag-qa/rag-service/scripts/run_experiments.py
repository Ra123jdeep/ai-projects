"""RAG Lab experiment runner for build, held-out, and follow-up splits.

Usage:
  python scripts/run_experiments.py --configs configs/experiments.json --docs-dir data/docs --questions data/testset.jsonl
  python scripts/run_experiments.py --configs configs/experiments.json --docs-dir data/docs --questions data/testset.jsonl --held-out data/held_out.jsonl --final
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sys
import time
import numpy as np

# Ensure rag-service/ is on sys.path when executed as `python scripts/run_experiments.py`.
ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from rag.config import load_configs
from rag.generate import MIN_RETRIEVAL_SCORE
from rag.loader import load_documents
from rag.metrics import first_hit_rank, mrr
from rag.pipeline import build_pipeline


def validate_sources_md(sources_path: Path, docs_dir: Path):
    """Refuse to run if SOURCES.md is missing or has fewer documented rows than documents."""
    if not sources_path.exists():
        raise FileNotFoundError(
            f"Refusing to start: missing {sources_path}. Every corpus document must be listed with source and licence."
        )

    docs = load_documents(docs_dir)
    text = sources_path.read_text(encoding="utf-8")

    data_rows = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped.startswith("|"):
            continue
        cells = [c.strip() for c in stripped.strip("|").split("|")]
        if not cells or all(set(c) <= set("-: ") for c in cells):
            continue
        if cells[0].lower() in ("document", "file", "doc_id"):
            continue
        data_rows.append(cells)

    if len(data_rows) < len(docs):
        raise ValueError(
            f"Refusing to start: {sources_path} has {len(data_rows)} document row(s), "
            f"but {docs_dir} contains {len(docs)} document(s)."
        )


def load_questions(path: Path):
    """Load standard or follow-up questions from .jsonl/.json and reject TODO placeholders."""
    raw_text = path.read_text(encoding="utf-8").strip()
    if path.suffix.lower() == ".json":
        items = json.loads(raw_text)
    else:
        items = [json.loads(line) for line in raw_text.splitlines() if line.strip()]

    is_followup = any("follow_up" in item for item in items)
    normalized = []
    for idx, item in enumerate(items, start=1):
        evidence = str(item.get("evidence", "")).strip()
        answerable = item.get("answerable")
        if answerable is None:
            answerable = bool(evidence)

        if "todo" in evidence.lower():
            raise ValueError(
                f"Refusing to run {path}: placeholder evidence 'TODO' found at item {idx}."
            )
        if answerable and not evidence:
            raise ValueError(
                f"Refusing to run {path}: answerable item {idx} has empty evidence."
            )

        if is_followup:
            normalized.append({
                "kind": "followup",
                "conversation": list(item.get("conversation") or []),
                "follow_up": item["follow_up"],
                "rewritten": item["rewritten"],
                "evidence": evidence,
                "answerable": bool(answerable),
            })
        else:
            normalized.append({
                "kind": "standard",
                "question": item["question"],
                "evidence": evidence,
                "answerable": bool(answerable),
            })
    return normalized, is_followup


def file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def validate_final_configs(final_configs_path: Path, configs_path: Path):
    """Ensure --final held-out runs only use a config file listed in FINAL_CONFIGS.txt (max 2)."""
    if not final_configs_path.exists():
        raise FileNotFoundError(
            f"Refusing held-out run: missing {final_configs_path}."
        )
    entries = [
        line.strip()
        for line in final_configs_path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]
    if not entries:
        raise ValueError(f"Refusing held-out run: {final_configs_path} is empty.")
    if len(entries) > 2:
        raise ValueError(
            f"Refusing held-out run: {final_configs_path} lists {len(entries)} configs (maximum 2 allowed)."
        )

    base_dir = final_configs_path.resolve().parent
    resolved_allowed = set()
    for entry in entries:
        p = Path(entry)
        resolved_allowed.add((p if p.is_absolute() else base_dir / p).resolve())
        resolved_allowed.add(Path(entry).resolve())

    if configs_path.resolve() not in resolved_allowed:
        raise ValueError(
            f"Refusing held-out run: {configs_path} is not listed in {final_configs_path}."
        )


def check_and_record_held_out(ledger_path: Path, config_hash: str):
    """Refuse to run the held-out split twice for the same config file hash."""
    ledger = {}
    if ledger_path.exists():
        ledger = json.loads(ledger_path.read_text(encoding="utf-8"))

    if config_hash in ledger:
        raise RuntimeError(
            f"Refusing to run held-out split twice for config hash {config_hash[:12]} "
            f"(already ran at {ledger[config_hash]})."
        )

    ledger[config_hash] = datetime.now(timezone.utc).isoformat()
    ledger_path.parent.mkdir(parents=True, exist_ok=True)
    ledger_path.write_text(json.dumps(ledger, indent=2), encoding="utf-8")


def _compute_latency_stats(latencies_ms: list[float]) -> dict:
    if not latencies_ms:
        return {"median": 0.0, "p95": 0.0}
    arr = np.asarray(latencies_ms, dtype=np.float64)
    return {
        "median": round(float(np.median(arr)), 3),
        "p95": round(float(np.percentile(arr, 95)), 3),
    }


def _build_followup_query(item: dict, mode: str) -> str:
    if mode == "raw":
        return item["follow_up"]
    if mode == "prepended":
        prev = item["conversation"][-1] if item["conversation"] else ""
        return f"{prev} {item['follow_up']}".strip()
    if mode == "human_rewritten":
        return item["rewritten"]
    raise ValueError(f"Unknown follow-up mode: {mode}")


def _evaluate_query_set(rag, cfg, items: list[dict], query_fn):
    answerable_qs = [q for q in items if q["answerable"]]
    unanswerable_qs = [q for q in items if not q["answerable"]]

    eval_k = max(cfg.top_k, 5)
    ranks = []
    latencies_ms = []

    for q in answerable_qs:
        query_text = query_fn(q)
        t0 = time.perf_counter()
        hits = rag.retrieve(query_text, k=eval_k)
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)
        ranks.append(first_hit_rank(hits, q["evidence"]))

    hit1_count = sum(1 for r in ranks if r is not None and r <= 1)
    hit3_count = sum(1 for r in ranks if r is not None and r <= 3)
    hit5_count = sum(1 for r in ranks if r is not None and r <= 5)
    mrr_val = round(mrr(ranks), 4) if ranks else 0.0

    under_idk_count = 0
    for q in unanswerable_qs:
        query_text = query_fn(q)
        t0 = time.perf_counter()
        hits = rag.retrieve(query_text, k=cfg.top_k)
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)
        best_score = max((h["score"] for h in hits), default=0.0)
        if best_score < MIN_RETRIEVAL_SCORE:
            under_idk_count += 1

    return {
        "hit_at_1": {"count": hit1_count, "total": len(answerable_qs)},
        "hit_at_3": {"count": hit3_count, "total": len(answerable_qs)},
        "hit_at_5": {"count": hit5_count, "total": len(answerable_qs)},
        "mrr": mrr_val,
        "latency_ms": _compute_latency_stats(latencies_ms),
        "unanswerable_under_idk": {
            "count": under_idk_count,
            "total": len(unanswerable_qs),
            "threshold": MIN_RETRIEVAL_SCORE,
        },
    }


def evaluate_config(
    cfg,
    docs_dir: Path,
    questions: list[dict],
    is_followup: bool = False,
    dense_embedder=None,
    reranker=None,
):
    rag = build_pipeline(
        docs_dir,
        cfg,
        dense_embedder=dense_embedder,
        reranker=reranker,
    )
    answerable_qs = [q for q in questions if q["answerable"]]
    unanswerable_qs = [q for q in questions if not q["answerable"]]

    base = {
        "config": cfg.to_dict(),
        "corpus_size": {"documents": len(rag.docs), "chunks": len(rag.chunks)},
        "question_counts": {
            "total": len(questions),
            "answerable": len(answerable_qs),
            "unanswerable": len(unanswerable_qs),
        },
    }

    if not is_followup:
        metrics = _evaluate_query_set(rag, cfg, questions, lambda q: q["question"])
        return {**base, "metrics": metrics}

    modes = {}
    for mode in ("raw", "prepended", "human_rewritten"):
        modes[mode] = _evaluate_query_set(
            rag,
            cfg,
            questions,
            lambda q, m=mode: _build_followup_query(q, m),
        )
    return {
        **base,
        "followup_modes": modes,
        "metrics": modes["raw"],
    }


def _fmt_ratio(entry):
    if entry["total"] == 0:
        return "0/0"
    return f"{entry['count']}/{entry['total']}"


def _fmt_delta(row_metrics, baseline_metrics, is_baseline):
    if is_baseline or baseline_metrics is None:
        return "baseline"
    total = row_metrics["hit_at_1"]["total"]
    diff = row_metrics["hit_at_1"]["count"] - baseline_metrics["hit_at_1"]["count"]
    sign = "+" if diff > 0 else ""
    return f"{sign}{diff} of {total}"


def print_results_table(split_name: str, rows: list[dict], baseline_name: str = None):
    baseline_row = None
    if rows:
        baseline_row = next(
            (r for r in rows if r["config"]["name"] == baseline_name),
            rows[0],
        )
    effective_base_name = baseline_row["config"]["name"] if baseline_row else "baseline"

    print(f"\n=== RAG Lab ({split_name} split) ===")
    header = (
        f"{'CONFIG':<24} | {'HIT@1':<7} | {'HIT@3':<7} | {'HIT@5':<7} | "
        f"{'MRR':<6} | {'MED(ms)':<8} | {'P95(ms)':<8} | "
        f"{'UNANS<IDK':<9} | DELTA vs {effective_base_name}"
    )
    print(header)
    print("-" * len(header))
    for r in rows:
        m = r["metrics"]
        is_base = baseline_row is not None and r["config"]["name"] == baseline_row["config"]["name"]
        delta_str = _fmt_delta(m, baseline_row["metrics"] if baseline_row else None, is_base)
        print(
            f"{r['config']['name']:<24} | "
            f"{_fmt_ratio(m['hit_at_1']):<7} | "
            f"{_fmt_ratio(m['hit_at_3']):<7} | "
            f"{_fmt_ratio(m['hit_at_5']):<7} | "
            f"{m['mrr']:<6.4f} | "
            f"{m['latency_ms']['median']:<8.2f} | "
            f"{m['latency_ms']['p95']:<8.2f} | "
            f"{_fmt_ratio(m['unanswerable_under_idk']):<9} | "
            f"{delta_str}"
        )


def print_followup_table(split_name: str, rows: list[dict]):
    print(f"\n=== RAG Lab Follow-up Modes ({split_name} split) ===")
    print("Note: Mode (c) human_rewritten is an upper bound written by a person, not an automatic rewrite.")
    header = (
        f"{'CONFIG':<24} | {'MODE':<16} | {'HIT@1':<7} | {'HIT@3':<7} | "
        f"{'HIT@5':<7} | {'MRR':<6} | {'MED(ms)':<8} | {'P95(ms)':<8}"
    )
    print(header)
    print("-" * len(header))
    labels = {
        "raw": "(a) raw",
        "prepended": "(b) prepended",
        "human_rewritten": "(c) human_upper",
    }
    for r in rows:
        for mode in ("raw", "prepended", "human_rewritten"):
            m = r["followup_modes"][mode]
            print(
                f"{r['config']['name']:<24} | "
                f"{labels[mode]:<16} | "
                f"{_fmt_ratio(m['hit_at_1']):<7} | "
                f"{_fmt_ratio(m['hit_at_3']):<7} | "
                f"{_fmt_ratio(m['hit_at_5']):<7} | "
                f"{m['mrr']:<6.4f} | "
                f"{m['latency_ms']['median']:<8.2f} | "
                f"{m['latency_ms']['p95']:<8.2f}"
            )


def run_experiments(
    configs_path: Path,
    docs_dir: Path,
    questions_path: Path,
    out_dir: Path,
    sources_path: Path,
    held_out_path: Path = None,
    final: bool = False,
    final_configs_path: Path = None,
    ledger_path: Path = None,
    baseline_name: str = None,
    dense_embedder=None,
    reranker=None,
):
    validate_sources_md(sources_path, docs_dir)

    configs = load_configs(configs_path)
    config_hash = file_sha256(configs_path)
    now_iso = datetime.now(timezone.utc).isoformat()
    date_slug = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")

    build_qs, build_is_followup = load_questions(questions_path)
    splits = [("build", build_qs, build_is_followup)]

    if held_out_path is not None:
        if not final:
            raise RuntimeError(
                "Refusing held-out run: you must pass --final and list the config in FINAL_CONFIGS.txt."
            )
        effective_final_configs = final_configs_path or (ROOT / "FINAL_CONFIGS.txt")
        validate_final_configs(effective_final_configs, configs_path)
        effective_ledger = ledger_path or (out_dir / ".held_out_runs.json")
        check_and_record_held_out(effective_ledger, config_hash)
        print("Running held-out split for configs:", ", ".join(c.name for c in configs))
        ho_qs, ho_is_followup = load_questions(held_out_path)
        splits.append(("held_out", ho_qs, ho_is_followup))

    out_dir.mkdir(parents=True, exist_ok=True)
    saved_files = []

    for split_name, qs, is_followup in splits:
        rows = [
            evaluate_config(
                cfg,
                docs_dir,
                qs,
                is_followup=is_followup,
                dense_embedder=dense_embedder,
                reranker=reranker,
            )
            for cfg in configs
        ]
        if is_followup:
            print_followup_table(split_name, rows)
        else:
            print_results_table(split_name, rows, baseline_name=baseline_name)

        payload = {
            "split": split_name,
            "is_followup": is_followup,
            "date": now_iso,
            "config_file": str(configs_path),
            "config_hash": config_hash,
            "results": rows,
        }
        if is_followup:
            payload["note"] = (
                "Mode (c) human_rewritten is an upper bound written by a person, not an automatic rewrite."
            )
        out_file = out_dir / f"rag_lab_{split_name}_{date_slug}.json"
        out_file.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        saved_files.append(out_file)
        print(f"Saved: {out_file}")

    return saved_files


def main():
    parser = argparse.ArgumentParser(description="Run RAG Lab experiments.")
    parser.add_argument("--configs", default="configs/experiments.json", help="Path to JSON configs file")
    parser.add_argument("--docs-dir", default="data/docs", help="Path to documents folder")
    parser.add_argument("--questions", default="data/testset.jsonl", help="Path to build questions file")
    parser.add_argument("--held-out", default=None, help="Optional held-out questions file (requires --final)")
    parser.add_argument("--final", action="store_true", help="Required flag to unlock held-out evaluation")
    parser.add_argument("--final-configs", default="FINAL_CONFIGS.txt", help="Path to FINAL_CONFIGS.txt")
    parser.add_argument("--baseline", default=None, help="Baseline config name for delta column")
    parser.add_argument("--out-dir", default="results", help="Output directory for JSON results")
    parser.add_argument("--sources", default="SOURCES.md", help="Path to SOURCES.md")
    parser.add_argument("--ledger", default=None, help="Path to held-out run ledger JSON")
    args = parser.parse_args()

    try:
        run_experiments(
            configs_path=Path(args.configs),
            docs_dir=Path(args.docs_dir),
            questions_path=Path(args.questions),
            out_dir=Path(args.out_dir),
            sources_path=Path(args.sources),
            held_out_path=Path(args.held_out) if args.held_out else None,
            final=args.final,
            final_configs_path=Path(args.final_configs),
            ledger_path=Path(args.ledger) if args.ledger else None,
            baseline_name=args.baseline,
        )
    except (FileNotFoundError, ValueError, RuntimeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
