"""API:  uvicorn app:app --reload     then open http://localhost:8000/docs"""
import os
from functools import lru_cache

from fastapi import FastAPI
from pydantic import BaseModel

from rag.pipeline import RAG

app = FastAPI(title="RAG Document Q&A")


@lru_cache(maxsize=1)
def get_rag():
    return RAG(os.getenv("DOCS_DIR", "data/docs"),
               chunk_size=int(os.getenv("CHUNK_SIZE", "60")),
               overlap=int(os.getenv("CHUNK_OVERLAP", "15")),
               embedder=os.getenv("EMBEDDER", "tfidf"))


class Question(BaseModel):
    question: str


@app.get("/health")
def health():
    return {"status": "ok", "chunks": len(get_rag().chunks)}


@app.post("/ask")
def ask(q: Question):
    r = get_rag().ask(q.question)
    return {"answer": r["answer"],
            "sources": [{"doc_id": s["doc_id"], "chunk_id": s["chunk_id"],
                         "score": round(s["score"], 3), "text": s["text"]} for s in r["sources"]]}
