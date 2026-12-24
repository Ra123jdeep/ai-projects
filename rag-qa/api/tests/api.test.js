import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { GeminiLlmProvider } from "../src/providers/geminiProvider.js";
import { OfflineLlmProvider } from "../src/providers/offlineProvider.js";
import { MAX_MESSAGE_LENGTH } from "../src/routes/chat.js";
import { createClaimService } from "../src/services/claimService.js";

function makeTestApp() {
  const claimService = createClaimService();
  const ragClient = {
    async searchPolicies() {
      return {
        answer: "Hotel stays are capped at 8,000 rupees per night in major cities.",
        sources: [
          {
            doc_id: "travel_expenses.txt",
            chunk_id: 0,
            score: 0.9,
            text: "Hotel stays are capped at 8,000 rupees per night in major cities."
          }
        ]
      };
    },
    async checkHealth() {
      return { ok: true, chunks: 12 };
    }
  };

  const app = createApp({
    llmProvider: new OfflineLlmProvider(),
    ragClient,
    claimService
  });

  return { app, claimService };
}

describe("Express API", () => {
  it("GET /health returns ok status and offline flag", async () => {
    const { app } = makeTestApp();
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.offline).toBe(true);
  });

  it("validates POST /chat inputs and returns 400 with clear errors", async () => {
    const { app } = makeTestApp();

    const missingEmp = await request(app).post("/chat").send({ message: "Hi" });
    expect(missingEmp.status).toBe(400);
    expect(missingEmp.body.error).toContain("employee_id");

    const emptyMsg = await request(app)
      .post("/chat")
      .send({ employee_id: "emp-001", message: "   " });
    expect(emptyMsg.status).toBe(400);
    expect(emptyMsg.body.error).toContain("message");

    const badHistory = await request(app)
      .post("/chat")
      .send({ employee_id: "emp-001", message: "Hi", history: "not-an-array" });
    expect(badHistory.status).toBe(400);
    expect(badHistory.body.error).toContain("history");

    const tooLong = await request(app)
      .post("/chat")
      .send({ employee_id: "emp-001", message: "a".repeat(MAX_MESSAGE_LENGTH + 1) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error).toContain(`${MAX_MESSAGE_LENGTH}`);
  });

  it("enforces cancel-draft ownership and blocks cancelling submitted claims", async () => {
    const { app, claimService } = makeTestApp();

    const chatRes = await request(app).post("/chat").send({
      employee_id: "emp-001",
      message: "Draft an expense claim of 1500 rupees for meals"
    });
    const claim = chatRes.body.tool_calls[0].output;
    expect(claim.status).toBe("draft");

    // Wrong employee cannot cancel
    const wrongOwner = await request(app)
      .post(`/claims/${claim.claim_id}/cancel`)
      .send({ employee_id: "emp-002" });
    expect(wrongOwner.status).toBe(403);

    // Owner can cancel a draft
    const cancelRes = await request(app)
      .post(`/claims/${claim.claim_id}/cancel`)
      .send({ employee_id: "emp-001" });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.claim.status).toBe("cancelled");
    expect(claimService.getClaim(claim.claim_id).status).toBe("cancelled");

    // A submitted claim cannot be cancelled
    const draft2 = claimService.draftClaim({
      employee_id: "emp-001",
      amount: 2000,
      category: "travel",
      description: "Cab fare"
    });
    claimService.confirmClaim(draft2.claim_id, "emp-001");
    const cancelSubmitted = await request(app)
      .post(`/claims/${draft2.claim_id}/cancel`)
      .send({ employee_id: "emp-001" });
    expect(cancelSubmitted.status).toBe(400);
    expect(cancelSubmitted.body.error).toContain("submitted");
  });

  it("restricts CORS to the configured web origin", async () => {
    const { app } = makeTestApp();
    const allowed = await request(app)
      .get("/health")
      .set("Origin", "http://localhost:5173");
    expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:5173");

    const disallowed = await request(app)
      .get("/health")
      .set("Origin", "https://evil.example.com");
    expect(disallowed.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("enforces per-IP rate limiting on POST /chat", async () => {
    const app = createApp({
      llmProvider: new OfflineLlmProvider(),
      ragClient: {
        async searchPolicies() {
          return { answer: "24 days.", sources: [] };
        },
        async checkHealth() {
          return { ok: true };
        }
      },
      rateLimitMaxPerMin: 2
    });

    const r1 = await request(app).post("/chat").send({ employee_id: "emp-001", message: "Hi 1" });
    const r2 = await request(app).post("/chat").send({ employee_id: "emp-001", message: "Hi 2" });
    const r3 = await request(app).post("/chat").send({ employee_id: "emp-001", message: "Hi 3" });

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.body.error).toMatch(/rate limit/i);
  });

  it("enforces the configurable daily model call cap", async () => {
    const app = createApp({
      llmProvider: new OfflineLlmProvider(),
      ragClient: {
        async searchPolicies() {
          return { answer: "24 days.", sources: [] };
        },
        async checkHealth() {
          return { ok: true };
        }
      },
      dailyModelCallCap: 2
    });

    // OfflineLlmProvider makes 2 generate() calls per /chat (route + format)
    const r1 = await request(app).post("/chat").send({ employee_id: "emp-001", message: "Hi" });
    const r2 = await request(app).post("/chat").send({ employee_id: "emp-001", message: "Hi again" });

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(429);
    expect(r2.body.error).toMatch(/daily model call cap/i);
  });

  it("never leaks raw provider errors in HTTP response body", async () => {
    const rawErr = Object.assign(
      new Error("INVALID_ARGUMENT: raw internal detail AIzaSecret12345"),
      { status: 400 }
    );
    const provider = new GeminiLlmProvider({
      model: "gemini-2.5-flash",
      client: { models: { generateContent: vi.fn().mockRejectedValue(rawErr) } },
      retryOptions: { logger: { error: vi.fn() } }
    });

    const app = createApp({
      llmProvider: provider,
      ragClient: {
        async searchPolicies() {
          return { answer: "I don't know.", sources: [] };
        },
        async checkHealth() {
          return { ok: true };
        }
      }
    });

    const res = await request(app)
      .post("/chat")
      .send({ employee_id: "emp-001", message: "Hi" });

    expect(res.status).toBe(502);
    expect(res.body.error).toBe(
      "The AI model could not complete this request. Please try again."
    );
    expect(JSON.stringify(res.body)).not.toContain("INVALID_ARGUMENT");
    expect(JSON.stringify(res.body)).not.toContain("AIzaSecret12345");
  });

  it("enforces confirm-before-submit, ownership, and idempotency for expense claims", async () => {
    const { app, claimService } = makeTestApp();

    // 1. Chat drafts a claim, never submits it.
    const chatRes = await request(app).post("/chat").send({
      employee_id: "emp-002",
      message: "Please draft an expense claim of 3200 rupees for a hotel stay"
    });
    expect(chatRes.status).toBe(200);
    const claim = chatRes.body.tool_calls[0].output;
    expect(claim.status).toBe("draft");
    expect(claimService.getClaim(claim.claim_id).status).toBe("draft");

    // 2. Another employee cannot confirm emp-002's claim.
    const wrongOwner = await request(app)
      .post(`/claims/${claim.claim_id}/confirm`)
      .send({ employee_id: "emp-001" });
    expect(wrongOwner.status).toBe(403);

    // 3. Confirming via POST /claims/:id/confirm submits the claim.
    const confirmRes = await request(app)
      .post(`/claims/${claim.claim_id}/confirm`)
      .send({ employee_id: "emp-002" });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.claim.status).toBe("submitted");
    expect(confirmRes.body.claim.submitted_at).toBeTruthy();

    // 4. Confirming twice is idempotent (returns 200 with same submitted_at).
    const secondConfirm = await request(app)
      .post(`/claims/${claim.claim_id}/confirm`)
      .send({ employee_id: "emp-002" });
    expect(secondConfirm.status).toBe(200);
    expect(secondConfirm.body.claim.submitted_at).toBe(confirmRes.body.claim.submitted_at);

    // 5. Confirming an unknown claim returns 404.
    const notFound = await request(app)
      .post("/claims/clm-doesnotexist/confirm")
      .send({ employee_id: "emp-002" });
    expect(notFound.status).toBe(404);
    expect(notFound.body.error).toContain("not found");
  });
});
