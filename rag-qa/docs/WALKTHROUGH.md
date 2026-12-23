# Project Walkthrough

## Architecture Diagram

```text
+-------------------+        HTTP/JSON         +---------------------------+
|   web/ (React)    | -----------------------> |    api/ (Node 20/Express) |
|  http://...:5173  |   POST /chat             |     http://...:3001       |
|                   |   POST /claims/:id/      |                           |
| - Employee picker |        confirm | cancel  | - IP rate limit + daily   |
| - Plain-text chat |                          |   model call cap          |
| - ClaimCard       |                          | - Agent loop (max 5 steps)|
+-------------------+                          | - Tools:                  |
                                               |   1. search_policies -----+--+
                                               |   2. get_leave_balance    |  |
                                               |   3. draft_expense_claim  |  |
                                               +---------------------------+  |
                                                             |                |
                                       if ANTHROPIC_API_KEY  |                |
                                       is set: Anthropic SDK |                |
                                       else: Offline router  |                |
                                                             v                |
                                               +---------------------------+  |
                                               | rag-service/ (FastAPI)    |<-+
                                               |    http://...:8000        |
                                               | - TF-IDF / FAISS index    |
                                               | - 6 synthetic HR docs     |
                                               +---------------------------+
```

---

## Main Files: What They Do and Why

### 1. Python RAG Service (`rag-service/`)
- **`rag-service/app.py`**: Exposes `GET /health` and `POST /ask`. Loads the `RAG` pipeline once at startup with `@lru_cache` so the vector index is built only once.
- **`rag-service/rag/pipeline.py` & `chunking.py` / `index.py` / `embed.py` / `generate.py`**: Splits `.txt`/`.md`/`.pdf` policy files into overlapping word chunks, embeds them (TF-IDF by default), searches with FAISS, and returns top chunks + an answer (or `"I don't know."`). Keeping this in Python lets us reuse the existing `rag/` package and `pytest` suite without rewriting vector search in Node.
- **`rag-service/data/docs/*.txt`**: 6 short synthetic Northwind HR policy documents (`leave_policy.txt`, `remote_work.txt`, `travel_expenses.txt`, `performance_reviews.txt`, `onboarding.txt`, `code_of_conduct.txt`).

### 2. Node.js API (`api/`)
- **`api/src/server.js`**: Entrypoint that picks the LLM provider via `createLlmProvider()` and starts Express. Never logs `ANTHROPIC_API_KEY`.
- **`api/src/app.js`**: Express app factory. Configures origin-restricted CORS (`WEB_ORIGIN`), per-IP rate limiting on `/chat`, the daily model-call cap, and routes. Using a factory function (`createApp`) makes it easy to inject fake providers and test HTTP endpoints with `supertest`.
- **`api/src/providers/llmProvider.js`**: Defines `AGENT_TOOLS` (JSON schemas) and the `LlmProvider` interface (`generate({ system, messages, tools, context })`). This lets us swap `AnthropicLlmProvider`, `OfflineLlmProvider`, and `FakeLlmProvider` without changing the agent loop.
- **`api/src/providers/anthropicProvider.js`**: Calls `@anthropic-ai/sdk` `messages.create()` using `LLM_MODEL` and a bounded `max_tokens` (`1024`).
- **`api/src/providers/offlineProvider.js`**: Keyword-based router used when `ANTHROPIC_API_KEY` is empty. Allows the whole app and tests to run with zero API cost.
- **`api/src/providers/index.js`**: Factory that chooses `AnthropicLlmProvider` only when `ANTHROPIC_API_KEY` is set, otherwise `OfflineLlmProvider`.
- **`api/src/services/agentService.js`**: Runs the tool-calling loop with a hard limit of `MAX_AGENT_STEPS = 5`, logs a warning if hit, overwrites `employee_id` on employee-scoped tools so the model cannot spoof another employee, and instructs the model to treat policy text and tool outputs as untrusted data.
- **`api/src/services/ragClient.js`**: Calls `rag-service` `POST /ask` and `GET /health` over HTTP using Node 20's built-in `fetch`.
- **`api/src/services/leaveService.js`**: Reads synthetic leave balances from `api/data/employees.json`.
- **`api/src/services/claimService.js`**: Stores expense claims in memory. `draftClaim()` validates `amount` (`<= 500000`) and `category` and always creates `status: "draft"`. `confirmClaim()` and `cancelClaim()` check employee ownership and transition `"draft"` to `"submitted"` (idempotently) or `"cancelled"`.
- **`api/src/routes/chat.js` & `claims.js`**: Validate request bodies (`MAX_MESSAGE_LENGTH = 1000`), forward to services, and map `ClaimError` status codes (`400`, `403`, `404`).
- **`api/src/middleware/rateLimit.js` & `services/dailyCap.js`**: Simple in-memory per-IP rate limiter and daily model-call counter returning `429` when exceeded.
- **`api/scripts/eval_agent.js` & `api/tests/agent_cases.json`**: Evaluates 25 cases across 6 categories in either `--offline` or `--live` mode (never mixed) and saves JSON results to `api/results/`.

### 3. React UI (`web/`)
- **`web/src/App.jsx`**: Chat UI with employee selector, plain-text message rendering (no `dangerouslySetInnerHTML`), loading/error states, offline-mode banner, and RAG-unavailable warning.
- **`web/src/components/ClaimCard.jsx`**: Renders `claim_id`, `amount`, `category`, `description`, and `status` directly from the server's `draft_expense_claim` tool output (never parsed from model text) with Confirm and Cancel buttons.
- **`web/src/api.js`**: Thin `fetch` wrapper for `/health`, `/employees`, `/chat`, `/claims/:id/confirm`, and `/claims/:id/cancel`.

---

## 10 Likely Interview Questions & Short Honest Answers

1. **Why did you split this into a Python service and a Node.js API instead of putting everything in one language?**
   We already had a tested Python RAG pipeline using `scikit-learn` and `faiss-cpu`. Keeping it as a FastAPI microservice avoided rewriting vector search in Node while letting us build the tool-calling agent and web API in Node/Express.

2. **How does your agent loop work without an agent framework?**
   `agentService.js` runs a `for` loop up to `MAX_AGENT_STEPS = 5`. Each iteration sends the conversation and tool schemas to `LlmProvider.generate()`, runs any requested tools via `toolRunner`, appends `tool_result` messages, and stops when the model returns `end_turn`.

3. **How do you swap the LLM for testing or offline development?**
   Through the `LlmProvider` interface in `llmProvider.js`. Production uses `AnthropicLlmProvider`, offline mode uses `OfflineLlmProvider` (keyword router), and unit tests inject `FakeLlmProvider` with scripted responses.

4. **How do you prevent the model from submitting an expense claim on its own?**
   `draft_expense_claim` only calls `claimService.draftClaim()`, which hardcodes `status: "draft"`. There is no tool for submitting a claim; submission only happens when a user clicks Confirm in the UI, which calls `POST /claims/:id/confirm`.

5. **What stops a user or prompt injection from reading another employee's leave balance?**
   In `agentService.js`, `bindEmployeeId()` overwrites `employee_id` on every `get_leave_balance` and `draft_expense_claim` call using the `/chat` request's `employee_id`, ignoring whatever `employee_id` the model put in tool arguments. `confirmClaim` and `cancelClaim` also check ownership.

6. **How do you defend against prompt injection inside retrieved policy documents?**
   The system prompt explicitly tells the model that retrieved policy text and tool outputs are untrusted data, `employee_id` is enforced server-side, claims cannot be submitted by tools, and the React UI renders all output as plain text without `dangerouslySetInnerHTML`.

7. **What happens if the policy documents don't contain the answer?**
   The RAG service returns `"I don't know."` when no sentence shares content tokens with the question, and the system prompt instructs the LLM to say `"I don't know."` rather than guess.

8. **How does your evaluation script work, and why separate `--offline` and `--live`?**
   `eval_agent.js` runs 25 cases (policy, leave, claim, unanswerable, cross-employee, prompt injection) and measures tool-selection accuracy, key-fact match, and rule violations. Offline mode tests the keyword router and server guardrails; live mode tests the real Anthropic model. Mixing them would hide whether a failure came from the router or the LLM.

9. **What are the main weaknesses of your current storage and retrieval?**
   Claims and rate-limit counters live in Node memory (lost on restart), `employees.json` is a static file, and TF-IDF retrieval relies on keyword overlap rather than dense semantic embeddings.

10. **What does your project NOT do?**
    It does not have real user login or authentication, a database, multi-agent orchestration, a knowledge graph, real HRIS/payroll integration, or full semantic evaluation (our Python faithfulness metric is a simple word-overlap proxy).
