"""Retrieval and answer-quality metrics."""
import re
from .generate import _content_tokens


def _norm(s):
    return " ".join(re.findall(r"[\w,%.]+", s.lower()))


def contains_evidence(chunk_text, evidence):
    return _norm(evidence) in _norm(chunk_text)


def first_hit_rank(chunks, evidence):
    """1-based rank of the first retrieved chunk that holds the evidence, or None."""
    for rank, c in enumerate(chunks, start=1):
        if contains_evidence(c["text"], evidence):
            return rank
    return None


def hit_rate_at_k(ranks, k):
    return sum(r is not None and r <= k for r in ranks) / len(ranks)


def mrr(ranks):
    return sum(1 / r for r in ranks if r) / len(ranks)


def faithfulness(answer, contexts):
    """Proxy: share of the answer's content words that appear in the retrieved text.
    Low = the answer used words that are not in the sources (possible invention)."""
    a = _content_tokens(answer)
    if not a:
        return 0.0
    ctx = set(_content_tokens(" ".join(contexts)))
    return sum(t in ctx for t in a) / len(a)
