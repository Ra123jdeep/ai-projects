import numpy as np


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

    def search(self, query, k=3):
        q = self.embedder.encode([query]).astype("float32")
        k = min(k, len(self.chunks))
        if self.faiss is not None:
            scores, idx = self.faiss.search(q, k)
            pairs = [(int(i), float(s)) for i, s in zip(idx[0], scores[0]) if i >= 0]
        else:
            sims = self.vecs @ q[0]
            pairs = [(int(i), float(sims[i])) for i in np.argsort(-sims)[:k]]
        return [{**self.chunks[i], "score": s} for i, s in pairs]
