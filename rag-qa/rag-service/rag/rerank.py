"""Cross-encoder reranking using sentence-transformers."""


class CrossEncoderReranker:
    """Reranks Stage-1 retrieval candidates with a sentence-transformers CrossEncoder."""

    def __init__(self, model_name="cross-encoder/ms-marco-MiniLM-L-6-v2"):
        try:
            from sentence_transformers import CrossEncoder
        except ImportError as exc:
            raise ImportError(
                "sentence-transformers is required for cross-encoder reranking. "
                "Install it with: pip install sentence-transformers"
            ) from exc
        self.model_name = model_name
        self.model = CrossEncoder(model_name)

    def rerank(self, query: str, candidates: list[dict], top_k: int) -> list[dict]:
        if not candidates:
            return []
        pairs = [[query, c["text"]] for c in candidates]
        scores = self.model.predict(pairs)
        scored = []
        for idx, (cand, score) in enumerate(zip(candidates, scores)):
            scored.append((
                float(score),
                idx,
                {
                    **cand,
                    "retrieval_score": float(cand.get("score", 0.0)),
                    "score": float(score),
                },
            ))
        scored.sort(key=lambda item: (-item[0], item[1]))
        return [item[2] for item in scored[:top_k]]
