"""Turn retrieved chunks into an answer. Uses Claude if a key exists, else a simple extractive fallback."""
import os
import re

STOP = set("a an the of to in on for and or is are was were be by with at from as it this that what who when how many much does do".split())


def _content_tokens(text):
    return [t for t in re.findall(r"\w+", text.lower()) if t not in STOP]


def extractive_answer(question, contexts, n=2):
    """Pick the n sentences that share the most words with the question."""
    q = set(_content_tokens(question))
    sentences = [s.strip() for c in contexts for s in re.split(r"(?<=[.!?])\s+", c) if s.strip()]
    if not sentences:
        return "I don't know."
    scored = sorted(sentences, key=lambda s: -len(q & set(_content_tokens(s))))
    if len(q & set(_content_tokens(scored[0]))) == 0:
        return "I don't know."
    return " ".join(scored[:n])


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


def answer(question, contexts, mode="auto"):
    use_llm = mode == "llm" or (mode == "auto" and os.getenv("ANTHROPIC_API_KEY"))
    return llm_answer(question, contexts) if use_llm else extractive_answer(question, contexts)
