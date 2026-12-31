"""Central configuration for the RAG pipeline."""
from dataclasses import asdict, dataclass
import json
from pathlib import Path
from typing import Optional


@dataclass(frozen=True)
class PipelineConfig:
    name: str = "default"
    chunking: str = "fixed"
    chunk_size: int = 120
    overlap: int = 20
    retriever: str = "tfidf"
    top_k: int = 3
    source_filter: Optional[str] = None
    rerank: Optional[dict] = None

    def __post_init__(self):
        if self.chunking not in ("fixed", "by_heading"):
            raise ValueError(f"Unsupported chunking strategy: {self.chunking!r}")
        if not 0 <= self.overlap < self.chunk_size:
            raise ValueError("need 0 <= overlap < chunk_size")
        if self.top_k < 1:
            raise ValueError("top_k must be >= 1")
        if not (
            self.retriever == "tfidf"
            or self.retriever.startswith("dense:")
            or self.retriever.startswith("st:")
            or self.retriever.startswith("hybrid:")
        ):
            raise ValueError(f"Unsupported retriever: {self.retriever!r}")
        if (
            self.retriever.startswith("dense:")
            or self.retriever.startswith("st:")
            or self.retriever.startswith("hybrid:")
        ):
            model_name = self.retriever.split(":", 1)[1].strip()
            if not model_name:
                raise ValueError(f"Retriever {self.retriever!r} must specify a model name")
        if self.rerank is not None:
            if not isinstance(self.rerank, dict):
                raise ValueError("rerank must be a dict or None")
            model = self.rerank.get("model")
            candidates = self.rerank.get("candidates")
            rerank_top_k = self.rerank.get("top_k")
            if not isinstance(model, str) or not model.strip():
                raise ValueError("rerank.model must be a non-empty string")
            if not isinstance(candidates, int) or not isinstance(rerank_top_k, int):
                raise ValueError("rerank.candidates and rerank.top_k must be integers")
            if rerank_top_k < 1 or candidates < rerank_top_k:
                raise ValueError("rerank requires candidates >= top_k >= 1")

    def to_dict(self):
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict) -> "PipelineConfig":
        allowed = {
            "name",
            "chunking",
            "chunk_size",
            "overlap",
            "retriever",
            "top_k",
            "source_filter",
            "rerank",
        }
        payload = {k: v for k, v in data.items() if k in allowed}
        if "embedder" in data and "retriever" not in payload:
            payload["retriever"] = data["embedder"]
        return cls(**payload)

    @classmethod
    def from_json(cls, path) -> "PipelineConfig":
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        if isinstance(raw, list):
            if not raw:
                raise ValueError(f"Config list in {path} is empty")
            raw = raw[0]
        return cls.from_dict(raw)


def load_configs(path) -> list[PipelineConfig]:
    """Load one or a list of PipelineConfig objects from a JSON file."""
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    if isinstance(raw, dict):
        return [PipelineConfig.from_dict(raw)]
    if isinstance(raw, list):
        return [PipelineConfig.from_dict(item) for item in raw]
    raise ValueError(f"Expected JSON object or list in {path}")
