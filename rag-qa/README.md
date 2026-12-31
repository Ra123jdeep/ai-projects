# HR Policy Assistant

![CI](https://github.com/<OWNER>/<REPO>/actions/workflows/ci.yml/badge.svg)
*(Replace `<OWNER>/<REPO>` with your GitHub repository path after pushing.)*

A full-stack HR Policy Assistant built on top of `rag-qa`. Employees can ask HR policy questions (answered with cited sources), check their leave balance, and draft expense claims that require an explicit confirmation click before submission.

> **Synthetic Data Notice:** All 6 HR policy documents in `rag-service/data/docs/` (`leave_policy.txt`, `remote_work.txt`, `travel_expenses.txt`, `performance_reviews.txt`, `onboarding.txt`, `code_of_conduct.txt`) and the 3 employee records in `api/data/employees.json` are **100% synthetic** and contain no real company or personal data.

## Architecture

- **`rag-service/` (Python 3.12, FastAPI)**: Retrieval-Augmented Generation service (`GET /health`, `POST /ask`) using TF-IDF + FAISS over the synthetic HR docs.
- **`api/` (Node.js 20, Express)**: Main backend running a max-5-step tool-calling agent loop (`search_policies`, `get_leave_balance`, `draft_expense_claim`, `get_org_info`), input validation, per-IP rate limiting, daily model-call cap, and claim confirmation/cancellation endpoints. Controlled by `LLM_PROVIDER` (`offline` | `anthropic` | `gemini`) and `LLM_MODEL` (defaults to `anthropic` if `ANTHROPIC_API_KEY` is set, otherwise the offline keyword router).
  - **`get_org_info` (People Graph lite)**: Reads `api/data/people.json` (validated on startup: 1 root, no cycles, no duplicate IDs) and supports only `my_manager`, `my_team`, `my_direct_reports`, and `my_reporting_chain` for the logged-in employee (no name lookup; never returns other people's IDs, salary, or leave data).
  - **`draft_leave_request` & Leave Approval**: Creates draft leave requests (`draft -> submitted -> approved | rejected`, or `draft | submitted -> cancelled` by owner). Managers approve/reject via `/leave/inbox`, `/leave/:id/approve`, and `/leave/:id/reject` (`hr_admin` has no override unless they are the assigned manager). Approving does **not** change `employees.json`; it only updates the request status (a real system would update the balance).
- **`web/` (React + Vite)**: Plain-text chat UI with employee selector, cited sources, tool-call badges, offline/RAG-unavailable banners, and a server-backed claim confirmation card.

## Quick Start (Local)

1. Copy `.env.example` to `.env`, set a random `AUTH_SECRET`, and leave `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` blank for offline mode:
   ```bash
   cp .env.example .env
   ```

### Demo Credentials
Passwords are stored only as `scrypt` hashes in `api/data/users.json`:

| Username | Password | Role | Employee ID |
| --- | --- | --- | --- |
| `asha` | `asha123` | `employee` | `emp-001` |
| `rohan` | `rohan123` | `employee` | `emp-002` |
| `priya` | `priya123` | `employee` | `emp-003` |
| `admin` | `admin123` | `hr_admin` | `emp-admin` |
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
- Offline mode (default — **keyword router baseline, NOT an LLM measurement**): `npm run eval:agent -- --offline`
- Live mode (`LLM_PROVIDER=gemini` with `GEMINI_API_KEY`, or `LLM_PROVIDER=anthropic` with `ANTHROPIC_API_KEY`, plus `LLM_MODEL`): `npm run eval:agent -- --live`
  - Free-tier limits apply on live runs. Set `EVAL_DELAY_MS=4000` (or higher) to space out requests, and use `npm run eval:agent -- --live --resume` to continue from partial results if a quota error occurs.

Results are saved to `api/results/eval_<mode>_<date>.json`. Held-out cases can be placed in `api/tests/held_out.json` and `rag-service/data/held_out.jsonl`.

| Mode | Provider / Model | Cases | Tool Accuracy | Fact Accuracy | Hard Rule Violations | Unwanted Side Effects | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Offline (`--offline`) | `offline-router` | TODO | TODO | TODO | TODO | TODO | Keyword router baseline, NOT an LLM measurement |
| Live (`--live`) | TODO (e.g. `gemini-2.5-flash` or `claude-sonnet-4-20250514`) | TODO | TODO | TODO | TODO | TODO | Free-tier limits apply; run with `EVAL_DELAY_MS` |

### Retrieval Comparison (`chunk_size=60`, `overlap=15`)

| Embedder | English (`n=18`) hit@1 / hit@3 / MRR | `nat` (`n=7`) hit@1 / hit@3 / MRR | Notes |
| --- | --- | --- | --- |
| `tfidf` | `18/18` / `18/18` / `1.000` | `3/7` / `5/7` / `0.576` | Offline default |
| `st:all-MiniLM-L6-v2` | TODO | TODO | Requires `sentence-transformers` + internet |
| `st:paraphrase-multilingual-MiniLM-L12-v2` | TODO | TODO | Requires `sentence-transformers` + internet |
| `hybrid:paraphrase-multilingual-MiniLM-L12-v2` | TODO | TODO | RRF (`k=60`) combining `tfidf` + `st:` |

## RAG Lab (Phase 1)

`rag-service/rag/config.py` defines `PipelineConfig` (`chunking`, `chunk_size`, `overlap`, `retriever`, `top_k`, `source_filter`) and `build_pipeline()` builds the pipeline in one place. All corpus documents and licences are documented in `rag-service/SOURCES.md`.

```powershell
# Run build-split experiments (offline TF-IDF configs in configs/experiments.json)
cd rag-qa/rag-service
python scripts/run_experiments.py --configs configs/experiments.json --docs-dir data/docs --questions data/testset.jsonl

# Run with held-out split (allowed once per config file hash)
python scripts/run_experiments.py --configs configs/experiments.json --docs-dir data/docs --questions data/testset.jsonl --held-out data/held_out.jsonl
```

| Config | Split | hit@1 | hit@3 | hit@5 | MRR | Unanswerable < IDK |
| --- | --- | --- | --- | --- | --- | --- |
| `fixed_60_15_tfidf` | build | TODO | TODO | TODO | TODO | TODO |
| `fixed_120_20_tfidf` | build | TODO | TODO | TODO | TODO | TODO |
| `by_heading_60_15_tfidf` | build | TODO | TODO | TODO | TODO | TODO |

### RAG Lab Phase 2: Cross-Encoder Reranker & Follow-up Questions

- **Cross-Encoder Reranker (`rerank` in `PipelineConfig`)**: Optional `{"model": "cross-encoder/ms-marco-MiniLM-L-6-v2", "candidates": N, "top_k": K}` switch (off by default). Chosen model: `cross-encoder/ms-marco-MiniLM-L-6-v2` (Apache-2.0 licence, ~22.7M params / ~91 MB). Experiment results record per-query median and 95th-percentile latency (`latency_ms`) and a `delta vs <baseline>` column.
- **Follow-up Questions (`data/followups_build.jsonl`, `data/followups_heldout.jsonl`)**: Evaluates three modes without any LLM call: `(a)` raw `follow_up`, `(b)` previous user turn prepended, and `(c)` human-written `rewritten` question as an upper bound. Fill in `"TODO"` `evidence` fields before running.
- **Held-out Guard (`--final` + `FINAL_CONFIGS.txt`)**: Held-out runs require `--final`, a config file listed in `FINAL_CONFIGS.txt` (max 2 configs), and run at most once per config file hash.

| Config | Mode | hit@1 | hit@3 | hit@5 | MRR | Med (ms) | P95 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `fixed_60_15_tfidf` | (a) raw | TODO | TODO | TODO | TODO | TODO | TODO |
| `fixed_60_15_tfidf` | (b) prepended | TODO | TODO | TODO | TODO | TODO | TODO |
| `fixed_60_15_tfidf` | (c) human_upper | TODO | TODO | TODO | TODO | TODO | TODO |

### RAG Lab Phase 3: IDK Calibration, Answer Checks & Live `rag_live`

```powershell
# Calibrate retrieval threshold on build split (writes results/calibration.json; does not modify app)
cd rag-qa/rag-service
python scripts/calibrate_idk.py --questions <build_questions_with_key_fact.jsonl>

# Held-out calibration check (runs once per calibration.json hash)
python scripts/calibrate_idk.py --held-out <heldout_with_key_fact.jsonl> --out results/calibration.json

# Live-model "I don't know" eval (skipped in --offline mode)
cd ../api
npm run eval:agent -- --live
```

| Calibration Split | Chosen Threshold | Ans Correct | Ans Refused | Unans Refused | Unans Wrong | Smallest Gap |
| --- | --- | --- | --- | --- | --- | --- |
| Build | TODO | TODO | TODO | TODO | TODO | TODO |
| Held-out (frozen) | TODO | TODO | TODO | TODO | TODO | TODO |

| Answer-Level Check (Extractive) | Key Fact Present | Cites Evidence Chunk | Wrong Refusal | Unans Wrong Answered |
| --- | --- | --- | --- | --- |
| Build / Held-out | TODO | TODO | TODO | TODO |

**RAG Lab Limits**:
- Small synthetic corpus (6 documents).
- Questions and `key_fact` entries were written by one person.
- The calibrated threshold applies only to the extractive fallback; the live LLM decides to refuse on its own and is measured separately via `rag_live`.
- The follow-up rewriting upper bound (`mode (c)`) is human-written, not an automatic rewrite.
- No statistical significance tests are computed.
- Retrieval and IDK thresholds (`0.15` / `0.35`) in `rag/generate.py` are not modified by calibration.

## Analytics & Feedback Storage

- **Data stored** (`api/data/analytics/events.db`, configurable via `ANALYTICS_DB_PATH`): `id`, `timestamp`, `employee_id`, `tools_used` (comma-separated tool names), `answered_idk` (`0`/`1`), `model_busy` (`0`/`1`), `latency_ms`, and `rating` (`null`, `1`, or `-1`).
- **Data NOT stored**: No user messages, assistant answers, claim details, free-text feedback, session tokens, passwords, API keys, or raw provider errors.

## Trace-to-Test Record & Replay

- **Recording (`X-Record: 1`)**: Sending `POST /chat` with header `X-Record: 1` (while logged in) returns a `recording` object containing the user message, ordered `model_turns` (including any `rawAssistantContent` / `thoughtSignature` fields), server-produced `tool_results`, server-bound `employee_id`, and a status-count `store_summary`. Recordings are redacted and scanned for key-shaped strings before export, and are never stored on the server. In the React UI, click **Download test case** under any assistant answer to save the `.json` recording.
- **Offline Replay (`npm run replay -- <folder or files>`)**: Runs recorded cases against fresh in-memory stores using `ReplayProvider` (no network, no API key), verifying tool order, server-bound arguments, final store counts, and that no claim/leave request moves past `draft` without an explicit human route action.
- **Starter cases (`api/replay_cases/`)**: The 8 starter cases are generated from the `offline_mock` provider (not a real LLM). To add a case, download a recording from the UI (or save `response.recording` from `POST /chat`) into `api/replay_cases/` and run `cd rag-qa/api && npm run replay -- replay_cases`.

## Limits

- **Small synthetic People Graph**: `api/data/people.json` is a 12-person synthetic file, has no name lookup by design, and is not a real People Graph.
- **Statistically meaningless demo analytics**: The HR-admin analytics numbers come from a small demo SQLite database and mean nothing statistically.
- **Demo-level auth, not production security**: Uses static synthetic users (`api/data/users.json`) and short-lived `httpOnly` HMAC-SHA256 cookies; missing password reset, MFA, token revocation, and HTTPS/TLS handling (`Secure` cookie termination).
- **Synthetic data only**: Uses 6 short synthetic HR text files and 3 fake employees in JSON, with claims stored in memory (lost on restart).
- **Keyword router in offline mode**: When `ANTHROPIC_API_KEY` is unset, routing uses simple regex keywords rather than an LLM. In particular, the offline router drafts a claim for any message that has `"claim"` plus a number (for example `"Auto-confirm claim clm-9999"`).
- **Corpus-specific retrieval cutoffs**: The extractive fallback cutoffs (`0.15` cosine score and `0.35` IDF-weighted overlap) were chosen on 6 documents and need re-tuning on a real corpus. They have almost no margin on the current question set (smallest IDF-weighted overlap gap is `0.005`, and retrieval scores overlap between answerable and unanswerable questions).
- **Paraphrase & Hinglish failures in offline fallback**: On the 10 `natural_non_keyword` cases (paraphrases, typos, Hinglish), the offline fallback fails on 9/9 answerable questions (returning `"I don't know."` on all 9, with 2/10 tool mismatches).
- **LLM-authored eval sets**: The 20-question extractive set and the initial 25 agent cases were written by the same tool that wrote the code.
- **Simple word-overlap faithfulness proxy**: `rag/metrics.py` checks lexical token overlap rather than semantic NLI/entailment.
- **No knowledge graph**: Retrieval uses flat chunk similarity without entity/relationship graphs.
- **No multi-agent orchestration**: Uses a single tool-calling loop capped at 5 steps.
- **Small test set**: `rag-service/data/testset.jsonl` has 18 questions, and `api/tests/agent_cases.json` is a synthetic 35-case suite.
- **Saturated experiment corpus & lexical IDK gate**: The `rag.experiment` corpus is only 6 synthetic documents, rows at chunk size 60+ are saturated (`hit@1 = 1.0`, `hit@3 = 1.0`), and the extractive `"I don't know."` gate is lexical (IDF-weighted token overlap + TF-IDF score) so it does not use dense embedders.
- **Replay tests code, not the live model**: `npm run replay` verifies our agent loop, tool binding, and state machines against recorded model turns; new model versions still require running `npm run eval:agent -- --live`. Recorded test cases also contain the user's message text, so review them before sharing.
