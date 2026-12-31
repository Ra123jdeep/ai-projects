"""Threshold calibration & extractive answer-level checks for RAG Lab Phase 3.

Does NOT modify rag/generate.py's MIN_RETRIEVAL_SCORE (0.15).

Usage:
  python scripts/calibrate_idk.py --questions data/testset.jsonl --configs configs/experiments.json
  python scripts/calibrate_idk.py --held-out data/held_out.jsonl --out results/calibration.json
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from rag.config import PipelineConfig, load_configs
from rag.generate import (
    MIN_RETRIEVAL_SCORE,
    _clean_sentences,
    _content_tokens,
    extractive_answer,
)
from rag.metrics import contains_evidence
from rag.pipeline import build_pipeline

SCORE_GRID = [0.05, 0.10, 0.15, 0.20, 0.25, 0.30, 0.35, 0.40, 0.45, 0.50]

SELECTION_RULE = (
    "Maximize total correct decisions (answerable_correct + unanswerable_refused) "
    "on the build split; ties go to the higher threshold."
)


def file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_calibration_questions(path: Path) -> list[dict]:
    """Load questions and refuse if any item is missing key_fact or has a TODO placeholder."""
    raw_text = path.read_text(encoding="utf-8").strip()
    if path.suffix.lower() == ".json":
        items = json.loads(raw_text)
    else:
        items = [json.loads(line) for line in raw_text.splitlines() if line.strip()]

    out = []
    for idx, item in enumerate(items, start=1):
        evidence = str(item.get("evidence", "")).strip()
        answerable = item.get("answerable")
        if answerable is None:
            answerable = bool(evidence)

        if "key_fact" not in item:
            raise ValueError(
                f"Refusing to run {path}: missing 'key_fact' field at item {idx}."
            )
        key_fact = "" if item.get("key_fact") is None else str(item.get("key_fact")).strip()
        if "todo" in key_fact.lower() or "todo" in evidence.lower():
            raise ValueError(
                f"Refusing to run {path}: 'TODO' placeholder found at item {idx}."
            )
        if answerable and not key_fact:
            raise ValueError(
                f"Refusing to run {path}: answerable item {idx} has empty 'key_fact'."
            )

        out.append({
            "question": item["question"],
            "evidence": evidence,
            "key_fact": key_fact,
            "answerable": bool(answerable),
        })
    return out


def compute_best_idf_overlap(question: str, contexts: list[str], idf_data) -> float:
    """Compute the same IDF-weighted overlap score used by extractive_answer."""
    q_tokens = set(_content_tokens(question))
    if not q_tokens:
        return 0.0
    sentences = _clean_sentences(contexts)
    if not sentences:
        return 0.0
    idf_map, default_idf = idf_data
    total_q_weight = sum(idf_map.get(t, default_idf) for t in q_tokens)
    if total_q_weight == 0:
        return 0.0

    def score_sentence(s):
        matched = q_tokens & set(_content_tokens(s))
        if not matched:
            return 0.0
        return sum(idf_map.get(t, default_idf) for t in matched) / total_q_weight

    return max(score_sentence(s) for s in sentences)


def evaluate_threshold(records: list[dict], threshold: float) -> dict:
    """Count the 4 confusion-matrix outcomes at a given retrieval score threshold."""
    ans_correct = 0
    ans_wrong_refused = 0
    unans_correct_refused = 0
    unans_wrong_answered = 0

    for rec in records:
        accepted = rec["best_score"] >= threshold
        if rec["answerable"]:
            if accepted:
                ans_correct += 1
            else:
                ans_wrong_refused += 1
        else:
            if accepted:
                unans_wrong_answered += 1
            else:
                unans_correct_refused += 1

    return {
        "threshold": threshold,
        "answerable_correct": ans_correct,
        "answerable_wrong_refused": ans_wrong_refused,
        "unanswerable_correct_refused": unans_correct_refused,
        "unanswerable_wrong_answered": unans_wrong_answered,
        "total_correct": ans_correct + unans_correct_refused,
    }


def compute_group_gap(records: list[dict]) -> dict:
    """Compute smallest gap between lowest answerable score and highest unanswerable score."""
    ans_scores = [r["best_score"] for r in records if r["answerable"]]
    unans_scores = [r["best_score"] for r in records if not r["answerable"]]
    if not ans_scores or not unans_scores:
        return {"smallest_gap": None, "overlaps": False}
    min_ans = min(ans_scores)
    max_unans = max(unans_scores)
    gap = round(min_ans - max_unans, 6)
    return {
        "min_answerable_score": round(min_ans, 6),
        "max_unanswerable_score": round(max_unans, 6),
        "smallest_gap": gap,
        "overlaps": gap <= 0,
    }


def select_threshold(sweep_results: list[dict]) -> float:
    """Fixed rule: maximize total_correct; ties go to the higher threshold."""
    best = max(sweep_results, key=lambda r: (r["total_correct"], r["threshold"]))
    return best["threshold"]


def run_answer_level_checks(rag, questions: list[dict]) -> dict:
    """Run extractive answer-level checks (no LLM)."""
    ans_total = 0
    key_fact_present = 0
    cites_evidence_chunk = 0
    wrong_refusal = 0

    unans_total = 0
    unans_wrong_answered = 0

    for q in questions:
        hits = rag.retrieve(q["question"])
        contexts = [h["text"] for h in hits]
        scores = [h["score"] for h in hits]
        ans = extractive_answer(
            q["question"],
            contexts,
            scores=scores,
            idf_data=rag.idf_data,
        )
        is_idk = ans.strip().lower() == "i don't know."

        if q["answerable"]:
            ans_total += 1
            if is_idk:
                wrong_refusal += 1
            else:
                if q["key_fact"].lower() in ans.lower():
                    key_fact_present += 1
                if q["evidence"] and any(contains_evidence(h["text"], q["evidence"]) for h in hits):
                    cites_evidence_chunk += 1
        else:
            unans_total += 1
            if not is_idk:
                unans_wrong_answered += 1

    return {
        "answerable": {
            "total": ans_total,
            "key_fact_present": key_fact_present,
            "cites_evidence_chunk": cites_evidence_chunk,
            "wrong_refusal": wrong_refusal,
        },
        "unanswerable": {
            "total": unans_total,
            "wrong_answered": unans_wrong_answered,
        },
    }


def _collect_records(rag, questions: list[dict]) -> list[dict]:
    records = []
    for q in questions:
        hits = rag.retrieve(q["question"])
        contexts = [h["text"] for h in hits]
        best_score = max((float(h["score"]) for h in hits), default=0.0)
        idf_overlap = compute_best_idf_overlap(q["question"], contexts, rag.idf_data)
        records.append({
            "question": q["question"],
            "answerable": q["answerable"],
            "best_score": best_score,
            "idf_overlap": round(idf_overlap, 6),
        })
    return records


def run_calibration(
    questions_path: Path,
    docs_dir: Path,
    out_path: Path,
    configs_path: Path = None,
    dense_embedder=None,
    reranker=None,
) -> dict:
    questions = load_calibration_questions(questions_path)
    cfg = load_configs(configs_path)[0] if configs_path else PipelineConfig()
    rag = build_pipeline(docs_dir, cfg, dense_embedder=dense_embedder, reranker=reranker)

    records = _collect_records(rag, questions)
    sweep = [evaluate_threshold(records, t) for t in SCORE_GRID]
    chosen = select_threshold(sweep)
    gap_info = compute_group_gap(records)
    answer_checks = run_answer_level_checks(rag, questions)

    print("\n=== Threshold Calibration Sweep (Build Split) ===")
    header = "THRESH | ANS_OK | ANS_REFUSED | UNANS_REFUSED | UNANS_WRONG | TOTAL_OK"
    print(header)
    print("-" * len(header))
    for row in sweep:
        print(
            f"{row['threshold']:<6.2f} | "
            f"{row['answerable_correct']:<6} | "
            f"{row['answerable_wrong_refused']:<11} | "
            f"{row['unanswerable_correct_refused']:<13} | "
            f"{row['unanswerable_wrong_answered']:<11} | "
            f"{row['total_correct']}"
        )

    if gap_info["smallest_gap"] is not None:
        overlap_msg = "OVERLAP" if gap_info["overlaps"] else "NO OVERLAP"
        print(
            f"\nSmallest gap (min answerable - max unanswerable): "
            f"{gap_info['smallest_gap']} [{overlap_msg}]"
        )
    print(f"Chosen threshold: {chosen} (rule: {SELECTION_RULE})")
    print(
        f"Note: App threshold was NOT modified. To apply this threshold in the app, "
        f"update MIN_RETRIEVAL_SCORE in rag/generate.py (currently {MIN_RETRIEVAL_SCORE})."
    )

    payload = {
        "chosen_threshold": chosen,
        "rule": SELECTION_RULE,
        "date": datetime.now(timezone.utc).isoformat(),
        "questions_file": str(questions_path),
        "questions_hash": file_sha256(questions_path),
        "config": cfg.to_dict(),
        "grid": SCORE_GRID,
        "gap_info": gap_info,
        "sweep": sweep,
        "answer_checks": answer_checks,
        "records": records,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    print(f"Saved calibration to {out_path}")
    return payload


def run_held_out_calibration(
    held_out_path: Path,
    docs_dir: Path,
    calibration_path: Path,
    ledger_path: Path = None,
    dense_embedder=None,
    reranker=None,
) -> dict:
    if not calibration_path.exists():
        raise FileNotFoundError(f"Calibration file not found: {calibration_path}")

    cal = json.loads(calibration_path.read_text(encoding="utf-8"))
    cal_hash = file_sha256(calibration_path)
    effective_ledger = ledger_path or (calibration_path.parent / ".calibration_heldout_runs.json")

    ledger = {}
    if effective_ledger.exists():
        ledger = json.loads(effective_ledger.read_text(encoding="utf-8"))
    if cal_hash in ledger:
        raise RuntimeError(
            f"Refusing to run held-out calibration check twice for calibration hash {cal_hash[:12]}."
        )

    ledger[cal_hash] = datetime.now(timezone.utc).isoformat()
    effective_ledger.parent.mkdir(parents=True, exist_ok=True)
    effective_ledger.write_text(json.dumps(ledger, indent=2), encoding="utf-8")

    questions = load_calibration_questions(held_out_path)
    cfg = PipelineConfig.from_dict(cal.get("config", {}))
    rag = build_pipeline(docs_dir, cfg, dense_embedder=dense_embedder, reranker=reranker)

    records = _collect_records(rag, questions)
    frozen_t = cal["chosen_threshold"]
    counts = evaluate_threshold(records, frozen_t)
    answer_checks = run_answer_level_checks(rag, questions)

    print(f"\n=== Held-Out Calibration Check (frozen threshold = {frozen_t}) ===")
    print(
        f"answerable_correct={counts['answerable_correct']}, "
        f"answerable_wrong_refused={counts['answerable_wrong_refused']}, "
        f"unanswerable_correct_refused={counts['unanswerable_correct_refused']}, "
        f"unanswerable_wrong_answered={counts['unanswerable_wrong_answered']}"
    )
    return {
        "frozen_threshold": frozen_t,
        "calibration_hash": cal_hash,
        "counts": counts,
        "answer_checks": answer_checks,
    }


def main():
    parser = argparse.ArgumentParser(description="Calibrate IDK retrieval threshold.")
    parser.add_argument("--questions", default="data/testset.jsonl", help="Build questions file")
    parser.add_argument("--configs", default=None, help="Optional PipelineConfig JSON file")
    parser.add_argument("--docs-dir", default="data/docs", help="Documents directory")
    parser.add_argument("--out", default="results/calibration.json", help="Calibration JSON path")
    parser.add_argument("--held-out", default=None, help="Run held-out check using frozen calibration.json")
    parser.add_argument("--ledger", default=None, help="Ledger path for held-out runs")
    args = parser.parse_args()

    try:
        if args.held_out:
            run_held_out_calibration(
                held_out_path=Path(args.held_out),
                docs_dir=Path(args.docs_dir),
                calibration_path=Path(args.out),
                ledger_path=Path(args.ledger) if args.ledger else None,
            )
        else:
            run_calibration(
                questions_path=Path(args.questions),
                docs_dir=Path(args.docs_dir),
                out_path=Path(args.out),
                configs_path=Path(args.configs) if args.configs else None,
            )
    except (FileNotFoundError, ValueError, RuntimeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
