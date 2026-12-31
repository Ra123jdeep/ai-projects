import numpy as np

from .embed import TfidfEmbedder


def reciprocal_rank_fusion(ranked_lists, k=60, top_k=None):
    """Merge ranked chunk lists using Reciprocal Rank Fusion: score = sum(1 / (k + rank))."""
    rrf_scores = {}
    chunks_by_key = {}

    for lst in ranked_lists:
        for rank, chunk in enumerate(lst, start=1):
            key = (chunk["doc_id"], chunk["chunk_id"])
            chunks_by_key[key] = chunk
            rrf_scores[key] = rrf_scores.get(key, 0.0) + 1.0 / (k + rank)

    sorted_keys = sorted(rrf_scores.keys(), key=lambda key: (-rrf_scores[key], key))
    if top_k is not None:
        sorted_keys = sorted_keys[:top_k]

    return [{**chunks_by_key[key], "score": float(rrf_scores[key])} for key in sorted_keys]


class VectorIndex:
    """Cosine-similarity search. Uses FAISS when installed, plain numpy otherwise."""

    def __init__(self, embedder, chunks):
        self.embedder, self.chunks = embedder, chunks
        embedder.fit([c["text"] for c in chunks])
        self.vecs = embedder.encode([c["text"] for c in chunks]).astype("float32")
        try:
            import faiss
            self.faiss = faiss.IndexFlatIP(self.vecs.shape[1])  # inner product == cosine on unit vectors
            self.faiss.add(self.vecs)
        except ImportError:
            self.faiss = None

    def search(self, query, k=3, source_filter=None):
        q = self.embedder.encode([query]).astype("float32")
        if source_filter:
            allowed = [i for i, c in enumerate(self.chunks) if c["doc_id"] == source_filter]
            if not allowed:
                return []
            k = min(k, len(allowed))
            sims = self.vecs[allowed] @ q[0]
            pairs = [(allowed[int(j)], float(sims[j])) for j in np.argsort(-sims)[:k]]
            return [{**self.chunks[i], "score": s} for i, s in pairs]

        k = min(k, len(self.chunks))
        if self.faiss is not None:
            scores, idx = self.faiss.search(q, k)
            pairs = [(int(i), float(s)) for i, s in zip(idx[0], scores[0]) if i >= 0]
        else:
            sims = self.vecs @ q[0]
            pairs = [(int(i), float(sims[i])) for i in np.argsort(-sims)[:k]]
        return [{**self.chunks[i], "score": s} for i, s in pairs]


class HybridIndex:
    """Combines TF-IDF and dense VectorIndex rankings via Reciprocal Rank Fusion (k=60)."""

    def __init__(self, dense_embedder, chunks, k=60):
        self.chunks = chunks
        self.k = k
        self.lexical = VectorIndex(TfidfEmbedder(), chunks)
        self.dense = VectorIndex(dense_embedder, chunks)

    def search(self, query, k=3, source_filter=None):
        eligible = [c for c in self.chunks if not source_filter or c["doc_id"] == source_filter]
        n = len(eligible)
        if n == 0:
            return []
        lex_hits = self.lexical.search(query, k=n, source_filter=source_filter)
        dense_hits = self.dense.search(query, k=n, source_filter=source_filter)
        return reciprocal_rank_fusion([lex_hits, dense_hits], k=self.k, top_k=min(k, n))
