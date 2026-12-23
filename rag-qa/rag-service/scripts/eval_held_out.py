"""Evaluate rag-service on rag-service/data/held_out.jsonl without tuning thresholds."""
from pathlib import Path
from rag.evaluate import evaluate, load_testset
from rag.pipeline import RAG

HELD_OUT = Path("data/held_out.jsonl")


def main():
    if not HELD_OUT.exists() or not HELD_OUT.read_text(encoding="utf-8").strip():
        print("Held-Out RAG Evaluation: data/held_out.jsonl is empty (0 cases).")
        return

    cases = load_testset(str(HELD_OUT))
    rag = RAG("data/docs", chunk_size=60, overlap=15, generator="extractive")
    metrics = evaluate(rag, cases)
    print(f"Held-Out RAG Evaluation ({len(cases)} cases): {metrics}")


if __name__ == "__main__":
    main()
