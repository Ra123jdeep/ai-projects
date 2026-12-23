"""Change ONE setting at a time and record what happens. This table is your resume story.

  python -m rag.experiment --docs data/docs --testset data/testset.jsonl
"""
import argparse
import csv
from pathlib import Path

from .evaluate import evaluate, load_testset
from .pipeline import RAG


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--docs", default="data/docs")
    p.add_argument("--testset", default="data/testset.jsonl")
    p.add_argument("--embedder", default="tfidf")
    p.add_argument("--sizes", nargs="+", type=int, default=[30, 60, 120])
    p.add_argument("--out", default="results")
    a = p.parse_args()

    testset = load_testset(a.testset)
    rows = []
    for size in a.sizes:
        for overlap in (0, size // 4):
            rag = RAG(a.docs, chunk_size=size, overlap=overlap, embedder=a.embedder, generator="extractive")
            metrics = evaluate(rag, testset)
            metrics["faithfulness"] = "not meaningful for extractive answers"
            rows.append({"embedder": a.embedder, "chunk_size": size, "overlap": overlap, **metrics})

    Path(a.out).mkdir(exist_ok=True)
    cols = list(rows[0])
    with open(Path(a.out) / "experiments.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        w.writerows(rows)
    print(" | ".join(cols))
    for r in rows:
        print(" | ".join(str(r[c]) for c in cols))


if __name__ == "__main__":
    main()
