import json

from .generate import answer
from .metrics import faithfulness, first_hit_rank, hit_rate_at_k, mrr


def load_testset(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(l) for l in f if l.strip()]


def evaluate(rag, testset, k_max=5):
    ranks, faith = [], []
    for t in testset:
        hits = rag.retrieve(t["question"], k_max)
        ranks.append(first_hit_rank(hits, t["evidence"]))
        top = [h["text"] for h in hits[:rag.top_k]]
        faith.append(faithfulness(answer(t["question"], top, rag.generator), top))
    return {
        "n_questions": len(testset), "n_chunks": len(rag.chunks),
        "hit@1": round(hit_rate_at_k(ranks, 1), 3),
        "hit@3": round(hit_rate_at_k(ranks, 3), 3),
        "mrr": round(mrr(ranks), 3),
        "faithfulness": round(sum(faith) / len(faith), 3),
    }
