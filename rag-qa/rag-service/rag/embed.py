"""Embedders turn text into vectors. TF-IDF works offline; sentence-transformers is better for real use."""
import numpy as np


class TfidfEmbedder:
    name = "tfidf"

    def __init__(self):
        from sklearn.feature_extraction.text import TfidfVectorizer
        self.vec = TfidfVectorizer(stop_words="english", ngram_range=(1, 2), sublinear_tf=True)

    def fit(self, texts):
        self.vec.fit(texts)

    def encode(self, texts):
        return self.vec.transform(texts).toarray().astype(np.float32)  # rows are L2-normalised


class SentenceTransformerEmbedder:
    def __init__(self, model="all-MiniLM-L6-v2"):
        try:
            from sentence_transformers import SentenceTransformer
        except ImportError as exc:
            raise ImportError(
                "sentence-transformers is required for 'st:' and 'hybrid:' embedders. "
                "Install it with: pip install sentence-transformers"
            ) from exc
        self.model = SentenceTransformer(model)
        self.name = f"st:{model}"

    def fit(self, texts):
        pass  # pretrained, nothing to fit

    def encode(self, texts):
        return np.asarray(self.model.encode(texts, normalize_embeddings=True), dtype=np.float32)


def get_embedder(name="tfidf"):
    if name == "tfidf":
        return TfidfEmbedder()
    if name.startswith("st:"):
        return SentenceTransformerEmbedder(name[3:])
    if name.startswith("dense:"):
        return SentenceTransformerEmbedder(name[6:])
    raise ValueError(f"Unknown embedder: {name}")
