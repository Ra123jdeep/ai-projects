from .chunking import chunk_documents
from .config import PipelineConfig
from .embed import get_embedder
from .generate import answer, compute_idf
from .index import HybridIndex, VectorIndex
from .loader import load_documents
from .rerank import CrossEncoderReranker


class RAG:
    def __init__(
        self,
        docs_dir,
        chunk_size=120,
        overlap=20,
        embedder="tfidf",
        top_k=3,
        generator="auto",
        config=None,
        dense_embedder=None,
        reranker=None,
    ):
        if config is None:
            config = PipelineConfig(
                chunking="fixed",
                chunk_size=chunk_size,
                overlap=overlap,
                retriever=embedder,
                top_k=top_k,
            )

        self.config = config
        docs = load_documents(docs_dir)
        if not docs:
            raise ValueError(f"No .txt/.md/.pdf documents found in {docs_dir}")

        self.docs = docs
        self.chunks = chunk_documents(
            docs,
            size=config.chunk_size,
            overlap=config.overlap,
            strategy=config.chunking,
        )
        self.idf_data = compute_idf([c["text"] for c in self.chunks])

        if config.retriever.startswith("hybrid:"):
            st_model = config.retriever[len("hybrid:"):].strip()
            if not st_model:
                raise ValueError("hybrid: embedder must specify a model, e.g. hybrid:all-MiniLM-L6-v2")
            dense = dense_embedder if dense_embedder is not None else get_embedder(f"st:{st_model}")
            self.index = HybridIndex(dense, self.chunks)
        elif config.retriever.startswith("dense:") or config.retriever.startswith("st:"):
            dense = dense_embedder if dense_embedder is not None else get_embedder(config.retriever)
            self.index = VectorIndex(dense, self.chunks)
        else:
            self.index = VectorIndex(get_embedder(config.retriever), self.chunks)

        self.top_k = config.top_k
        self.source_filter = config.source_filter
        self.generator = generator
        if reranker is not None:
            self.reranker = reranker
        elif config.rerank is not None:
            self.reranker = CrossEncoderReranker(config.rerank["model"])
        else:
            self.reranker = None

    @classmethod
    def from_config(
        cls,
        docs_dir,
        config: PipelineConfig,
        generator="auto",
        dense_embedder=None,
        reranker=None,
    ):
        return cls(
            docs_dir=docs_dir,
            config=config,
            generator=generator,
            dense_embedder=dense_embedder,
            reranker=reranker,
        )

    def retrieve(self, question, k=None, source_filter=None):
        effective_filter = source_filter if source_filter is not None else self.source_filter
        if self.reranker is None:
            return self.index.search(question, k or self.top_k, source_filter=effective_filter)
        target_k = k or self.config.rerank["top_k"]
        n_candidates = max(self.config.rerank["candidates"], target_k)
        candidates = self.index.search(question, n_candidates, source_filter=effective_filter)
        return self.reranker.rerank(question, candidates, top_k=target_k)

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


def build_pipeline(
    docs_dir,
    config: PipelineConfig = None,
    generator="auto",
    dense_embedder=None,
    reranker=None,
):
    """Single entry point to construct a RAG pipeline from a PipelineConfig."""
    cfg = config or PipelineConfig()
    return RAG.from_config(
        docs_dir=docs_dir,
        config=cfg,
        generator=generator,
        dense_embedder=dense_embedder,
        reranker=reranker,
    )
