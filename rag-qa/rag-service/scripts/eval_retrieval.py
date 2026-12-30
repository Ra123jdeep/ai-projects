"""Measure retrieval-only metrics (hit@1, hit@3, MRR) at chunk_size=60, overlap=15
for English testset.jsonl (n=18), retrieval-eligible nat cases (n=7), and optional --held-out.
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path
import numpy as np

sys.path.insert(0, ".")
from rag.chunking import chunk_documents
from rag.evaluate import load_testset
from rag.index import HybridIndex
from rag.loader import load_documents
from rag.metrics import first_hit_rank, hit_rate_at_k, mrr
from rag.pipeline import RAG

DEFAULT_EMBEDDERS = [
    "tfidf",
    "st:all-MiniLM-L6-v2",
    "st:paraphrase-multilingual-MiniLM-L12-v2",
    "hybrid:paraphrase-multilingual-MiniLM-L12-v2",
]


class FakeDenseEmbedder:
    """Deterministic offline hash-projection embedder for testing HybridIndex without network."""
    name = "fake-dense"

    def __init__(self, dims=32):
        self.dims = dims

    def fit(self, texts):
        pass

    def encode(self, texts):
        vecs = np.zeros((len(texts), self.dims), dtype=np.float32)
        for row_idx, text in enumerate(texts):
            for tok in text.lower().split():
                bucket = int(hashlib.md5(tok.encode("utf-8")).hexdigest(), 16) % self.dims
                vecs[row_idx, bucket] += 1.0
            norm = np.linalg.norm(vecs[row_idx])
            if norm > 0:
                vecs[row_idx] /= norm
        return vecs


def score_retrieval(retrieve_fn, items, k_max=5):
    ranks = [first_hit_rank(retrieve_fn(item["question"], k_max), item["evidence"]) for item in items]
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


def build_retriever(docs_dir, embedder_name):
    if embedder_name == "hybrid:fake":
        docs = load_documents(docs_dir)
        chunks = chunk_documents(docs, size=60, overlap=15)
        idx = HybridIndex(FakeDenseEmbedder(), chunks)
        return lambda q, k: idx.search(q, k=k)
    rag = RAG(docs_dir, chunk_size=60, overlap=15, embedder=embedder_name, generator="extractive")
    return rag.retrieve


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--docs", default="data/docs")
    p.add_argument("--testset", default="data/testset.jsonl")
    p.add_argument("--agent-cases", default="../api/tests/agent_cases.json")
    p.add_argument("--held-out", default=None)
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

    held_out_cases = []
    if args.held_out and Path(args.held_out).exists() and Path(args.held_out).read_text(encoding="utf-8").strip():
        held_out_cases = load_testset(args.held_out)

    held_hdr = f" | {'Held hit@1':<14} {'Held hit@3':<14} {'Held MRR':>8}" if held_out_cases else ""
    print(
        f"Retrieval-only eval (chunk_size=60, overlap=15) | english (n={len(eng_cases)}) | nat (n={len(nat_cases)})"
        + (f" | held-out (n={len(held_out_cases)})" if held_out_cases else "")
        + "\n"
    )
    header = (
        f"{'Embedder':<44} | "
        f"{'Eng hit@1':<14} {'Eng hit@3':<14} {'Eng MRR':>7} | "
        f"{'nat hit@1':<14} {'nat hit@3':<14} {'nat MRR':>7}"
        + held_hdr
    )
    print(header)
    print("-" * len(header))

    per_embedder_nat = []
    for emb in args.embedders:
        try:
            retrieve_fn = build_retriever(args.docs, emb)
            eng = score_retrieval(retrieve_fn, eng_cases)
            nat = score_retrieval(retrieve_fn, nat_cases)
            held_col = ""
            if held_out_cases:
                held = score_retrieval(retrieve_fn, held_out_cases)
                held_col = f" | {held['h1_str']:<14} {held['h3_str']:<14} {held['mrr']:8.3f}"
            print(
                f"{emb:<44} | "
                f"{eng['h1_str']:<14} {eng['h3_str']:<14} {eng['mrr']:7.3f} | "
                f"{nat['h1_str']:<14} {nat['h3_str']:<14} {nat['mrr']:7.3f}"
                + held_col
            )
            per_embedder_nat.append((emb, nat["ranks"]))
        except Exception as exc:
            print(f"{emb:<44} | [FAILED/SKIPPED: {type(exc).__name__}: {exc}]")

    print("\nPer-question nat ranks (k_max=5):")
    for emb, ranks in per_embedder_nat:
        print(f"  Embedder: {emb}")
        for item, rank in zip(nat_cases, ranks):
            rank_label = str(rank) if rank is not None else "miss"
            print(f"    [{item['id']}] rank={rank_label:<4} | {item['question']}")


if __name__ == "__main__":
    main()
