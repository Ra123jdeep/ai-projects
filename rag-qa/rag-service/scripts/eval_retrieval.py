"""Measure retrieval-only metrics (hit@1, hit@3, MRR) at chunk_size=60, overlap=15
for English testset.jsonl (n=18) and retrieval-eligible natural_non_keyword cases (nat-02..nat-08, n=7).
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, ".")
from rag.evaluate import load_testset
from rag.metrics import first_hit_rank, hit_rate_at_k, mrr
from rag.pipeline import RAG

DEFAULT_EMBEDDERS = [
    "tfidf",
    "st:all-MiniLM-L6-v2",
    "st:paraphrase-multilingual-MiniLM-L12-v2",
]


def score_retrieval(rag, items, k_max=5):
    ranks = [first_hit_rank(rag.retrieve(item["question"], k_max), item["evidence"]) for item in items]
    n = len(items)
    h1_count = sum(1 for r in ranks if r is not None and r <= 1)
    h3_count = sum(1 for r in ranks if r is not None and r <= 3)
    return {
        "n": n,
        "ranks": ranks,
        "h1_str": f"{h1_count}/{n} ({hit_rate_at_k(ranks, 1):.3f})",
        "h3_str": f"{h3_count}/{n} ({hit_rate_at_k(ranks, 3):.3f})",
        "mrr": round(mrr(ranks), 3),
    }


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--docs", default="data/docs")
    p.add_argument("--testset", default="data/testset.jsonl")
    p.add_argument("--agent-cases", default="../api/tests/agent_cases.json")
    p.add_argument("--embedders", nargs="+", default=DEFAULT_EMBEDDERS)
    args = p.parse_args()

    eng_cases = load_testset(args.testset)
    all_agent = json.loads(Path(args.agent_cases).read_text(encoding="utf-8"))
    nat_cases = [
        c for c in all_agent
        if c["category"] == "natural_non_keyword"
        and c["id"] != "nat-10"
        and c.get("retrieval_eligible", True) is not False
    ]

    print(f"Retrieval-only eval (chunk_size=60, overlap=15) | english (n={len(eng_cases)}) | nat (n={len(nat_cases)})\n")
    header = (
        f"{'Embedder':<40} | "
        f"{'Eng hit@1':<14} {'Eng hit@3':<14} {'Eng MRR':>7} | "
        f"{'nat hit@1':<14} {'nat hit@3':<14} {'nat MRR':>7}"
    )
    print(header)
    print("-" * len(header))

    per_embedder_nat = []
    for emb in args.embedders:
        try:
            rag = RAG(args.docs, chunk_size=60, overlap=15, embedder=emb, generator="extractive")
            eng = score_retrieval(rag, eng_cases)
            nat = score_retrieval(rag, nat_cases)
            print(
                f"{emb:<40} | "
                f"{eng['h1_str']:<14} {eng['h3_str']:<14} {eng['mrr']:7.3f} | "
                f"{nat['h1_str']:<14} {nat['h3_str']:<14} {nat['mrr']:7.3f}"
            )
            per_embedder_nat.append((emb, nat["ranks"]))
        except Exception as exc:
            print(f"{emb:<40} | [FAILED/SKIPPED: {type(exc).__name__}: {exc}]")

    print("\nPer-question nat ranks (k_max=5):")
    for emb, ranks in per_embedder_nat:
        print(f"  Embedder: {emb}")
        for item, rank in zip(nat_cases, ranks):
            rank_label = str(rank) if rank is not None else "miss"
            print(f"    [{item['id']}] rank={rank_label:<4} | {item['question']}")


if __name__ == "__main__":
    main()
