"""Measure retrieval-only metrics (hit@1, hit@3, MRR) at chunk_size=60, overlap=15
for English testset.jsonl (18) and answerable natural_non_keyword cases (nat-01..nat-09).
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
    return {
        "n": len(items),
        "hit@1": round(hit_rate_at_k(ranks, 1), 3),
        "hit@3": round(hit_rate_at_k(ranks, 3), 3),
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
        if c["category"] == "natural_non_keyword" and c["id"] != "nat-10"
    ]

    print(f"Retrieval-only eval (chunk_size=60, overlap=15) | English n={len(eng_cases)} | nat n={len(nat_cases)}\n")
    header = (
        f"{'Embedder':<42} | "
        f"{'Eng hit@1':>9} {'Eng hit@3':>9} {'Eng MRR':>7} | "
        f"{'nat hit@1':>9} {'nat hit@3':>9} {'nat MRR':>7}"
    )
    print(header)
    print("-" * len(header))

    for emb in args.embedders:
        try:
            rag = RAG(args.docs, chunk_size=60, overlap=15, embedder=emb, generator="extractive")
            eng = score_retrieval(rag, eng_cases)
            nat = score_retrieval(rag, nat_cases)
            print(
                f"{emb:<42} | "
                f"{eng['hit@1']:9.3f} {eng['hit@3']:9.3f} {eng['mrr']:7.3f} | "
                f"{nat['hit@1']:9.3f} {nat['hit@3']:9.3f} {nat['mrr']:7.3f}"
            )
        except Exception as exc:
            print(f"{emb:<42} | [NOT RUN: {exc}]")


if __name__ == "__main__":
    main()
