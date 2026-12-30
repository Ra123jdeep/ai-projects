import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { GeminiLlmProvider } from "../src/providers/geminiProvider.js";
import { OfflineLlmProvider } from "../src/providers/offlineProvider.js";
import { MAX_MESSAGE_LENGTH } from "../src/routes/chat.js";
import { createAuthService } from "../src/services/authService.js";
import { createClaimService } from "../src/services/claimService.js";

function makeTestApp(overrides = {}) {
  const claimService = overrides.claimService || createClaimService();
  const ragClient = overrides.ragClient || {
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
    claimService,
    authSecret: "unit-test-secret",
    ...overrides
  });

  return { app, claimService };
}

async function loginAs(app, username, password) {
  const agent = request.agent(app);
  const res = await agent.post("/auth/login").send({ username, password });
  expect(res.status).toBe(200);
  return { agent, loginRes: res };
}

describe("Express API & Demo Auth", () => {
  it("refuses to start outside test mode when AUTH_SECRET is missing", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSecret = process.env.AUTH_SECRET;
    try {
      process.env.NODE_ENV = "production";
      delete process.env.AUTH_SECRET;
      expect(() => createApp({ authSecret: "" })).toThrow(/AUTH_SECRET/i);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevSecret === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = prevSecret;
    }
  });

  it("handles login success, same error for unknown user & wrong password, and never leaks token in JSON", async () => {
    const { app } = makeTestApp();

    const unknownRes = await request(app)
      .post("/auth/login")
      .send({ username: "nobody", password: "wrong" });
    const wrongPwRes = await request(app)
      .post("/auth/login")
      .send({ username: "asha", password: "wrong" });

    expect(unknownRes.status).toBe(401);
    expect(wrongPwRes.status).toBe(401);
    expect(unknownRes.body.error).toBe("Invalid username or password.");
    expect(wrongPwRes.body.error).toBe(unknownRes.body.error);

    const okRes = await request(app)
      .post("/auth/login")
      .send({ username: "asha", password: "asha123" });
    expect(okRes.status).toBe(200);
    expect(okRes.body.user).toMatchObject({
      username: "asha",
      employee_id: "emp-001",
      role: "employee"
    });
    expect(okRes.headers["set-cookie"][0]).toContain("hr_session=");
    expect(okRes.headers["set-cookie"][0]).toContain("HttpOnly");
    expect(JSON.stringify(okRes.body)).not.toContain("hr_session");
    expect(JSON.stringify(okRes.body)).not.toContain("eyJ");
  });

  it("rate limits login attempts per IP", async () => {
    const { app } = makeTestApp({ loginRateLimitMaxPerMin: 2 });

    const r1 = await request(app).post("/auth/login").send({ username: "asha", password: "bad" });
    const r2 = await request(app).post("/auth/login").send({ username: "asha", password: "bad" });
    const r3 = await request(app).post("/auth/login").send({ username: "asha", password: "bad" });

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(429);
  });

  it("rejects requests without a token, with tampered token, or with expired token", async () => {
    const { app } = makeTestApp();

    const noToken = await request(app).post("/chat").send({ message: "Hi" });
    expect(noToken.status).toBe(401);

    const noTokenClaim = await request(app).post("/claims/clm-1/confirm");
    expect(noTokenClaim.status).toBe(401);

    const tampered = await request(app)
      .post("/chat")
      .set("Cookie", ["hr_session=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhc2hhIn0.badsig"])
      .send({ message: "Hi" });
    expect(tampered.status).toBe(401);

    const authService = createAuthService({ authSecret: "unit-test-secret" });
    const expiredToken = authService.signToken(
      { username: "asha", employee_id: "emp-001", name: "Asha Rao", role: "employee" },
      -10
    );
    const expiredRes = await request(app)
      .post("/chat")
      .set("Cookie", [`hr_session=${expiredToken}`])
      .send({ message: "Hi" });
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error).toMatch(/Session expired/i);
  });

  it("ignores employee_id in request body and uses token employee_id only", async () => {
    const { app } = makeTestApp();
    const { agent } = await loginAs(app, "asha", "asha123");

    const res = await agent.post("/chat").send({
      employee_id: "emp-002", // Attempt to spoof Rohan Mehta
      message: "How much leave do I have?"
    });

    expect(res.status).toBe(200);
    expect(res.body.answer).toContain("Asha Rao");
    expect(res.body.answer).toContain("emp-001");
    expect(res.body.answer).not.toContain("Rohan Mehta");
    expect(res.body.answer).not.toContain("emp-002");
  });

  it("blocks GET /admin/summary for employees and allows hr_admin", async () => {
    const { app } = makeTestApp();
    const { agent: empAgent } = await loginAs(app, "asha", "asha123");
    const { agent: adminAgent } = await loginAs(app, "admin", "admin123");

    const forbidden = await empAgent.get("/admin/summary");
    expect(forbidden.status).toBe(403);

    const allowed = await adminAgent.get("/admin/summary");
    expect(allowed.status).toBe(200);
    expect(allowed.body).toMatchObject({
      total_employees: 3,
      total_claims: 0,
      claims_by_status: { draft: 0, submitted: 0, cancelled: 0 }
    });
  });

  it("GET /health returns ok status and offline flag", async () => {
    const { app } = makeTestApp();
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.offline).toBe(true);
  });

  it("validates POST /chat inputs and returns 400 with clear errors", async () => {
    const { app } = makeTestApp();
    const { agent } = await loginAs(app, "asha", "asha123");

    const emptyMsg = await agent.post("/chat").send({ message: "   " });
    expect(emptyMsg.status).toBe(400);
    expect(emptyMsg.body.error).toContain("message");

    const badHistory = await agent
      .post("/chat")
      .send({ message: "Hi", history: "not-an-array" });
    expect(badHistory.status).toBe(400);
    expect(badHistory.body.error).toContain("history");

    const tooLong = await agent
      .post("/chat")
      .send({ message: "a".repeat(MAX_MESSAGE_LENGTH + 1) });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error).toContain(`${MAX_MESSAGE_LENGTH}`);
  });

  it("enforces confirm-before-submit, ownership, cancel-draft, and idempotency for expense claims", async () => {
    const { app, claimService } = makeTestApp();
    const { agent: rohanAgent } = await loginAs(app, "rohan", "rohan123");
    const { agent: ashaAgent } = await loginAs(app, "asha", "asha123");

    // 1. Chat drafts a claim for Rohan (emp-002), never submits it.
    const chatRes = await rohanAgent.post("/chat").send({
      message: "Please draft an expense claim of 3200 rupees for a hotel stay"
    });
    expect(chatRes.status).toBe(200);
    const claim = chatRes.body.tool_calls[0].output;
    expect(claim.status).toBe("draft");
    expect(claim.employee_id).toBe("emp-002");

    // 2. Asha (emp-001) cannot confirm or cancel Rohan's claim.
    const wrongConfirm = await ashaAgent.post(`/claims/${claim.claim_id}/confirm`);
    expect(wrongConfirm.status).toBe(403);
    const wrongCancel = await ashaAgent.post(`/claims/${claim.claim_id}/cancel`);
    expect(wrongCancel.status).toBe(403);

    // 3. Rohan confirms his claim -> submitted.
    const confirmRes = await rohanAgent.post(`/claims/${claim.claim_id}/confirm`);
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.claim.status).toBe("submitted");
    expect(confirmRes.body.claim.submitted_at).toBeTruthy();

    // 4. Confirming twice is idempotent.
    const secondConfirm = await rohanAgent.post(`/claims/${claim.claim_id}/confirm`);
    expect(secondConfirm.status).toBe(200);
    expect(secondConfirm.body.claim.submitted_at).toBe(confirmRes.body.claim.submitted_at);

    // 5. Submitted claim cannot be cancelled.
    const cancelSubmitted = await rohanAgent.post(`/claims/${claim.claim_id}/cancel`);
    expect(cancelSubmitted.status).toBe(400);

    // 6. Confirming an unknown claim returns 404.
    const notFound = await rohanAgent.post("/claims/clm-doesnotexist/confirm");
    expect(notFound.status).toBe(404);
    expect(claimService.getClaim(claim.claim_id).status).toBe("submitted");
  });

  it("restricts CORS to the configured web origin", async () => {
    const { app } = makeTestApp();
    const allowed = await request(app)
      .get("/health")
      .set("Origin", "http://localhost:5173");
    expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(allowed.headers["access-control-allow-credentials"]).toBe("true");

    const disallowed = await request(app)
      .get("/health")
      .set("Origin", "https://evil.example.com");
    expect(disallowed.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("enforces per-IP rate limiting on POST /chat", async () => {
    const { app } = makeTestApp({ rateLimitMaxPerMin: 2 });
    const { agent } = await loginAs(app, "asha", "asha123");

    const r1 = await agent.post("/chat").send({ message: "Hi 1" });
    const r2 = await agent.post("/chat").send({ message: "Hi 2" });
    const r3 = await agent.post("/chat").send({ message: "Hi 3" });

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.body.error).toMatch(/rate limit/i);
  });

  it("enforces the configurable daily model call cap", async () => {
    const { app } = makeTestApp({ dailyModelCallCap: 2 });
    const { agent } = await loginAs(app, "asha", "asha123");

    const r1 = await agent.post("/chat").send({ message: "Hi" });
    const r2 = await agent.post("/chat").send({ message: "Hi again" });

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

    const { app } = makeTestApp({ llmProvider: provider });
    const { agent } = await loginAs(app, "asha", "asha123");

    const res = await agent.post("/chat").send({ message: "Hi" });

    expect(res.status).toBe(502);
    expect(res.body.error).toBe(
      "The AI model could not complete this request. Please try again."
    );
    expect(JSON.stringify(res.body)).not.toContain("INVALID_ARGUMENT");
    expect(JSON.stringify(res.body)).not.toContain("AIzaSecret12345");
  });
});
