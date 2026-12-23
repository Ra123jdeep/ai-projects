"""Turn retrieved chunks into an answer. Uses Claude if a key exists, else a simple extractive fallback."""
import math
import os
import re

STOP = set("a an the of to in on for and or is are was were be by with at from as it this that what who when where how many much does do did can may must".split())

MIN_RETRIEVAL_SCORE = 0.15
MIN_WEIGHTED_OVERLAP = 0.35


def _content_tokens(text):
    return [t for t in re.findall(r"\w+", text.lower()) if t not in STOP]


def compute_idf(texts):
    """Compute smoothed IDF weights across a corpus of chunk texts."""
    n = len(texts)
    df = {}
    for text in texts:
        for tok in set(_content_tokens(text)):
            df[tok] = df.get(tok, 0) + 1
    return {tok: math.log((n + 1) / (count + 1)) + 1.0 for tok, count in df.items()}, math.log(n + 1) + 1.0


def _is_title_fragment(sentence):
    """Skip document title headers like 'Northwind Remote Work Policy.'."""
    stripped = sentence.strip()
    if re.match(r"^Northwind\b[\w\s&]+\b(Policy|Conduct)\.?$", stripped, re.IGNORECASE):
        return True
    words = stripped.split()
    if len(words) <= 4 and not any(ch.isdigit() for ch in stripped):
        return True
    return False


def _clean_sentences(contexts):
    """Split contexts into unique, non-title sentences."""
    raw = [s.strip() for c in contexts for s in re.split(r"(?<=[.!?])\s+", c) if s.strip()]
    unique = []
    seen_norm = []
    for s in raw:
        if _is_title_fragment(s):
            continue
        norm = re.sub(r"\s+", " ", s.lower()).strip()
        if any(norm == prev or norm in prev or prev in norm for prev in seen_norm):
            continue
        seen_norm.append(norm)
        unique.append(s)
    return unique


def extractive_answer(question, contexts, n=2, scores=None, idf_data=None):
    """Pick the n sentences with highest IDF-weighted overlap; return 'I don't know.' below threshold."""
    if scores is not None and (not scores or max(scores) < MIN_RETRIEVAL_SCORE):
        return "I don't know."

    q_tokens = set(_content_tokens(question))
    if not q_tokens:
        return "I don't know."

    sentences = _clean_sentences(contexts)
    if not sentences:
        return "I don't know."

    if idf_data is None:
        idf_map, default_idf = compute_idf(contexts)
    else:
        idf_map, default_idf = idf_data

    total_q_weight = sum(idf_map.get(t, default_idf) for t in q_tokens)

    def score_sentence(s):
        matched = q_tokens & set(_content_tokens(s))
        if not matched or total_q_weight == 0:
            return 0.0
        return sum(idf_map.get(t, default_idf) for t in matched) / total_q_weight

    scored = sorted(sentences, key=lambda s: -score_sentence(s))
    best_overlap = score_sentence(scored[0])
    if best_overlap < MIN_WEIGHTED_OVERLAP:
        return "I don't know."

    selected = [s for s in scored[:n] if score_sentence(s) > 0]
    return " ".join(selected) if selected else "I don't know."


PROMPT = """Answer the question using ONLY the context below. If the answer is not in the context, say "I don't know."

Context:
{context}

Question: {question}
Answer in one or two sentences."""


def llm_answer(question, contexts, model=None):
    import anthropic
    model = model or os.getenv("RAG_LLM_MODEL", "claude-haiku-5-5")
    r = anthropic.Anthropic().messages.create(
        model=model, max_tokens=300,
        messages=[{"role": "user", "content": PROMPT.format(context="\n---\n".join(contexts), question=question)}],
    )
    return "".join(b.text for b in r.content if b.type == "text").strip()


def answer(question, contexts, mode="auto", scores=None, idf_data=None):
    use_llm = mode == "llm" or (mode == "auto" and os.getenv("ANTHROPIC_API_KEY"))
    return llm_answer(question, contexts) if use_llm else extractive_answer(
        question, contexts, scores=scores, idf_data=idf_data
    )
