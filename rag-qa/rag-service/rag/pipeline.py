from .chunking import chunk_documents
from .embed import get_embedder
from .generate import answer, compute_idf
from .index import HybridIndex, VectorIndex
from .loader import load_documents


class RAG:
    def __init__(self, docs_dir, chunk_size=120, overlap=20, embedder="tfidf", top_k=3, generator="auto"):
        docs = load_documents(docs_dir)
        if not docs:
            raise ValueError(f"No .txt/.md/.pdf documents found in {docs_dir}")
        self.chunks = chunk_documents(docs, chunk_size, overlap)
        self.idf_data = compute_idf([c["text"] for c in self.chunks])
        if isinstance(embedder, str) and embedder.startswith("hybrid:"):
            st_model = embedder[len("hybrid:"):].strip()
            if not st_model:
                raise ValueError("hybrid: embedder must specify a model, e.g. hybrid:all-MiniLM-L6-v2")
            self.index = HybridIndex(get_embedder(f"st:{st_model}"), self.chunks)
        else:
            self.index = VectorIndex(get_embedder(embedder), self.chunks)
        self.top_k, self.generator = top_k, generator

    def retrieve(self, question, k=None):
        return self.index.search(question, k or self.top_k)

    def ask(self, question):
        hits = self.retrieve(question)
        return {
            "answer": answer(
                question,
                [h["text"] for h in hits],
                self.generator,
                scores=[h["score"] for h in hits],
                idf_data=self.idf_data,
            ),
            "sources": hits,
        }
