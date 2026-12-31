"""RAG Lab experiment runner for build and held-out splits.

Usage:
  python scripts/run_experiments.py --configs configs/experiments.json --docs-dir data/docs --questions data/testset.jsonl
  python scripts/run_experiments.py --configs configs/experiments.json --docs-dir data/docs --questions data/testset.jsonl --held-out data/held_out.jsonl
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sys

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
    """Load questions from .jsonl or .json, normalizing `answerable`."""
    raw_text = path.read_text(encoding="utf-8").strip()
    if path.suffix.lower() == ".json":
        items = json.loads(raw_text)
    else:
        items = [json.loads(line) for line in raw_text.splitlines() if line.strip()]

    normalized = []
    for item in items:
        answerable = item.get("answerable")
        if answerable is None:
            answerable = bool(item.get("evidence"))
        normalized.append({
            "question": item["question"],
            "evidence": item.get("evidence", ""),
            "answerable": bool(answerable),
        })
    return normalized


def file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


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


def evaluate_config(cfg, docs_dir: Path, questions: list[dict], dense_embedder=None):
    rag = build_pipeline(docs_dir, cfg, dense_embedder=dense_embedder)
    answerable_qs = [q for q in questions if q["answerable"]]
    unanswerable_qs = [q for q in questions if not q["answerable"]]

    eval_k = max(cfg.top_k, 5)
    ranks = []
    for q in answerable_qs:
        hits = rag.retrieve(q["question"], k=eval_k)
        ranks.append(first_hit_rank(hits, q["evidence"]))

    hit1_count = sum(1 for r in ranks if r is not None and r <= 1)
    hit3_count = sum(1 for r in ranks if r is not None and r <= 3)
    hit5_count = sum(1 for r in ranks if r is not None and r <= 5)
    mrr_val = round(mrr(ranks), 4) if ranks else 0.0

    under_idk_count = 0
    for q in unanswerable_qs:
        hits = rag.retrieve(q["question"], k=cfg.top_k)
        best_score = max((h["score"] for h in hits), default=0.0)
        if best_score < MIN_RETRIEVAL_SCORE:
            under_idk_count += 1

    return {
        "config": cfg.to_dict(),
        "corpus_size": {"documents": len(rag.docs), "chunks": len(rag.chunks)},
        "question_counts": {
            "total": len(questions),
            "answerable": len(answerable_qs),
            "unanswerable": len(unanswerable_qs),
        },
        "metrics": {
            "hit_at_1": {"count": hit1_count, "total": len(answerable_qs)},
            "hit_at_3": {"count": hit3_count, "total": len(answerable_qs)},
            "hit_at_5": {"count": hit5_count, "total": len(answerable_qs)},
            "mrr": mrr_val,
            "unanswerable_under_idk": {
                "count": under_idk_count,
                "total": len(unanswerable_qs),
                "threshold": MIN_RETRIEVAL_SCORE,
            },
        },
    }


def _fmt_ratio(entry):
    if entry["total"] == 0:
        return "0/0"
    return f"{entry['count']}/{entry['total']}"


def print_results_table(split_name: str, rows: list[dict]):
    print(f"\n=== RAG Lab ({split_name} split) ===")
    header = (
        f"{'CONFIG':<24} | {'HIT@1':<7} | {'HIT@3':<7} | {'HIT@5':<7} | "
        f"{'MRR':<6} | {'UNANS < IDK'}"
    )
    print(header)
    print("-" * len(header))
    for r in rows:
        m = r["metrics"]
        print(
            f"{r['config']['name']:<24} | "
            f"{_fmt_ratio(m['hit_at_1']):<7} | "
            f"{_fmt_ratio(m['hit_at_3']):<7} | "
            f"{_fmt_ratio(m['hit_at_5']):<7} | "
            f"{m['mrr']:<6.4f} | "
            f"{_fmt_ratio(m['unanswerable_under_idk'])}"
        )


def run_experiments(
    configs_path: Path,
    docs_dir: Path,
    questions_path: Path,
    out_dir: Path,
    sources_path: Path,
    held_out_path: Path = None,
    ledger_path: Path = None,
    dense_embedder=None,
):
    validate_sources_md(sources_path, docs_dir)

    configs = load_configs(configs_path)
    config_hash = file_sha256(configs_path)
    now_iso = datetime.now(timezone.utc).isoformat()
    date_slug = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")

    splits = [("build", load_questions(questions_path))]
    if held_out_path is not None:
        effective_ledger = ledger_path or (out_dir / ".held_out_runs.json")
        check_and_record_held_out(effective_ledger, config_hash)
        splits.append(("held_out", load_questions(held_out_path)))

    out_dir.mkdir(parents=True, exist_ok=True)
    saved_files = []

    for split_name, qs in splits:
        rows = [
            evaluate_config(cfg, docs_dir, qs, dense_embedder=dense_embedder)
            for cfg in configs
        ]
        print_results_table(split_name, rows)

        payload = {
            "split": split_name,
            "date": now_iso,
            "config_file": str(configs_path),
            "config_hash": config_hash,
            "results": rows,
        }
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
    parser.add_argument("--held-out", default=None, help="Optional held-out questions file (runs once per config hash)")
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
            ledger_path=Path(args.ledger) if args.ledger else None,
        )
    except (FileNotFoundError, ValueError, RuntimeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
