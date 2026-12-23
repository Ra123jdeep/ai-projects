# HR Policy Assistant

A full-stack HR Policy Assistant built on top of `rag-qa`. Employees can ask HR policy questions (answered with cited sources), check their leave balance, and draft expense claims that require an explicit confirmation click before submission.

> **Synthetic Data Notice:** All 6 HR policy documents in `rag-service/data/docs/` (`leave_policy.txt`, `remote_work.txt`, `travel_expenses.txt`, `performance_reviews.txt`, `onboarding.txt`, `code_of_conduct.txt`) and the 3 employee records in `api/data/employees.json` are **100% synthetic** and contain no real company or personal data.

## Architecture

- **`rag-service/` (Python 3.12, FastAPI)**: Retrieval-Augmented Generation service (`GET /health`, `POST /ask`) using TF-IDF + FAISS over the synthetic HR docs.
- **`api/` (Node.js 20, Express)**: Main backend running a max-5-step tool-calling agent loop (`search_policies`, `get_leave_balance`, `draft_expense_claim`), input validation, per-IP rate limiting, daily model-call cap, and claim confirmation/cancellation endpoints. Uses `@anthropic-ai/sdk` when `ANTHROPIC_API_KEY` is set, or an offline keyword router when no key is set.
- **`web/` (React + Vite)**: Plain-text chat UI with employee selector, cited sources, tool-call badges, offline/RAG-unavailable banners, and a server-backed claim confirmation card.

## Quick Start (Local)

1. Copy `.env.example` to `.env` (leave `ANTHROPIC_API_KEY` blank for offline mode):
   ```bash
   cp .env.example .env
   ```
2. Start the Python RAG service:
   ```bash
   cd rag-service
   uvicorn app:app --port 8000
   ```
3. Start the Node API:
   ```bash
   cd api
   npm install
   npm start
   ```
4. Start the React UI:
   ```bash
   cd web
   npm install
   npm run dev
   ```
   Open `http://localhost:5173`.

## Quick Start (Docker Compose)

```bash
cp .env.example .env
docker compose up --build
```

## Running Tests

- **Python RAG service**: `cd rag-service && pytest -v`
- **Node API**: `cd api && npm test`
- **React UI**: `cd web && npm test`

## Agent Evaluation (`npm run eval:agent`)

Start `rag-service` on port `8000`, then run from `api/`:
- Offline mode (default, keyword router): `npm run eval:agent -- --offline`
- Live mode (uses `ANTHROPIC_API_KEY` + `LLM_MODEL`): `npm run eval:agent -- --live`

Results are saved to `api/results/eval_<mode>_<date>.json`.

| Mode | Cases | Tool Accuracy | Fact Accuracy | Rules Broken | Notes |
| --- | --- | --- | --- | --- | --- |
| Offline (`--offline`) | TODO | TODO | TODO | TODO | Run `npm run eval:agent -- --offline` |
| Live (`--live`) | TODO | TODO | TODO | TODO | Run `npm run eval:agent -- --live` |

## Limits

- **No login / authentication**: Uses a dropdown employee selector only; there is no session or identity verification.
- **Synthetic data only**: Uses 6 short synthetic HR text files and 3 fake employees in JSON, with claims stored in memory (lost on restart).
- **Keyword router in offline mode**: When `ANTHROPIC_API_KEY` is unset, routing uses simple regex keywords rather than an LLM.
- **Simple word-overlap faithfulness proxy**: `rag/metrics.py` checks lexical token overlap rather than semantic NLI/entailment.
- **No knowledge graph**: Retrieval uses flat chunk similarity without entity/relationship graphs.
- **No multi-agent orchestration**: Uses a single tool-calling loop capped at 5 steps.
- **Small test set**: `rag-service/data/testset.jsonl` has 10 questions and `api/tests/agent_cases.json` has 25 cases.
