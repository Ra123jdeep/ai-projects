# RAG Document Q&A with Measured Quality

Ask questions over your own documents. Every answer comes with its sources, and retrieval quality is **measured**, not guessed.

## How it works
1. Load `.txt`, `.md`, `.pdf` files from a folder.
2. Split into word chunks (size and overlap are settings).
3. Turn chunks into vectors (TF-IDF offline, or sentence-transformers) and store them in FAISS.
4. For a question, fetch the top-k chunks and answer from them only (Claude if `ANTHROPIC_API_KEY` is set, otherwise a simple extractive fallback).
5. Serve through FastAPI. Run in Docker.

## Quick start (no API key needed)
```bash
pip install -r requirements.txt
python -m pytest -q
uvicorn app:app --reload          # then open http://localhost:8000/docs
```
Docker: `docker build -t rag-qa . && docker run -p 8000:8000 rag-qa`

## Measure quality
```bash
python -m rag.experiment --docs data/docs --testset data/testset.jsonl
python -m rag.experiment --embedder st:all-MiniLM-L6-v2     # after installing sentence-transformers
```
Metrics:
- **hit@k**: was the chunk holding the correct evidence in the top k results?
- **MRR**: how high up was it, on average?
- **faithfulness (proxy)**: share of answer words that appear in the retrieved text. Low means the answer may invent things.

## Use your own documents (required before you show this to anyone)
- The 3 sample files in `data/docs` are tiny and made up. On them, even simple retrieval scores near 100%, so those numbers prove nothing.
- Put 20-50 real documents in `data/docs` (public reports, policies, papers).
- Write 30-50 questions in `data/testset.jsonl`: `question`, `answer`, and `evidence` (an exact phrase from the document).
- Run the experiment, change one setting at a time, and record before/after below.

## Results
> Fill in after YOUR real run on YOUR documents.

| Embedder | Chunk size | Overlap | hit@1 | hit@3 | MRR | Faithfulness |
|----------|-----------|---------|-------|-------|-----|--------------|
| TODO     | TODO      | TODO    | TODO  | TODO  | TODO| TODO         |

## Limits (be honest about these in interviews)
- Faithfulness is a word-overlap proxy, not a true hallucination test. Add an LLM judge to improve it.
- Chunks are split by words, not by meaning or headings.
- No reranker or hybrid search yet. Adding one and measuring the gain is a good next step.
- This project does not use LangChain. Do not list LangChain on your resume for it.
