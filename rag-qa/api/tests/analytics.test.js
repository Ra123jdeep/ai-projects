import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { OfflineLlmProvider } from "../src/providers/offlineProvider.js";
import { createAnalyticsStore } from "../src/services/analyticsStore.js";

function makeAnalyticsTestApp() {
  const analyticsStore = createAnalyticsStore({ dbPath: ":memory:" });
  const app = createApp({
    llmProvider: new OfflineLlmProvider(),
    ragClient: {
      async searchPolicies() {
        return {
          answer: "24 days of paid annual leave.",
          sources: [{ doc_id: "leave_policy.txt", chunk_id: 0, score: 0.9, text: "24 days." }]
        };
      },
      async checkHealth() {
        return { ok: true, chunks: 14 };
      }
    },
    analyticsStore,
    authSecret: "unit-test-secret"
  });
  return { app, analyticsStore };
}

async function loginAs(app, username, password) {
  const agent = request.agent(app);
  const res = await agent.post("/auth/login").send({ username, password });
  expect(res.status).toBe(200);
  return agent;
}

describe("Answer feedback & HR-admin analytics", () => {
  it("writes one event per /chat and stores NO message text, answers, or tokens", async () => {
    const { app, analyticsStore } = makeAnalyticsTestApp();
    const asha = await loginAs(app, "asha", "asha123");

    const chatRes = await asha.post("/chat").send({
      message: "SECRET_USER_QUESTION_TEXT about annual leave"
    });
    expect(chatRes.status).toBe(200);
    expect(chatRes.body.event_id).toMatch(/^evt-/);

    const rows = await analyticsStore.listRawEventsForTest();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: chatRes.body.event_id,
      employee_id: "emp-001",
      tools_used: "search_policies",
      answered_idk: 0,
      model_busy: 0,
      rating: null
    });

    const serialized = JSON.stringify(rows);
    expect(serialized).not.toContain("SECRET_USER_QUESTION_TEXT");
    expect(serialized).not.toContain("24 days of paid annual leave");
    expect(serialized).not.toContain("hr_session");
    expect(serialized).not.toContain("eyJ");
  });

  it("allows rating only own event once and rejects wrong user, double rating, and invalid rating", async () => {
    const { app } = makeAnalyticsTestApp();
    const asha = await loginAs(app, "asha", "asha123");
    const rohan = await loginAs(app, "rohan", "rohan123");

    const chatRes = await asha.post("/chat").send({ message: "How much leave do I have?" });
    const eventId = chatRes.body.event_id;

    // Unauthenticated rejected
    const noAuth = await request(app).post("/feedback").send({ event_id: eventId, rating: 1 });
    expect(noAuth.status).toBe(401);

    // Wrong user rejected
    const wrongUser = await rohan.post("/feedback").send({ event_id: eventId, rating: 1 });
    expect(wrongUser.status).toBe(403);

    // Invalid rating rejected
    const badRating = await asha.post("/feedback").send({ event_id: eventId, rating: 5 });
    expect(badRating.status).toBe(400);

    // Owner rates once -> 200
    const okRating = await asha.post("/feedback").send({ event_id: eventId, rating: 1 });
    expect(okRating.status).toBe(200);
    expect(okRating.body).toEqual({ ok: true, event_id: eventId, rating: 1 });

    // Double rating rejected
    const secondRating = await asha.post("/feedback").send({ event_id: eventId, rating: -1 });
    expect(secondRating.status).toBe(400);
  });

  it("blocks GET /admin/analytics for employees and handles empty database for hr_admin", async () => {
    const { app } = makeAnalyticsTestApp();
    const asha = await loginAs(app, "asha", "asha123");
    const admin = await loginAs(app, "admin", "admin123");

    const forbidden = await asha.get("/admin/analytics");
    expect(forbidden.status).toBe(403);

    const empty = await admin.get("/admin/analytics");
    expect(empty.status).toBe(200);
    expect(empty.body.total_questions).toBe(0);
    expect(empty.body.idk_rate).toBeNull();
    expect(empty.body.model_busy_rate).toBeNull();
    expect(empty.body.avg_latency_ms).toBeNull();
    expect(empty.body.p95_latency_ms).toBeNull();
    expect(empty.body.per_day).toHaveLength(14);
    expect(empty.body.per_day.every((d) => d.count === 0)).toBe(true);
  });

  it("returns null rates when fewer than 5 events exist", async () => {
    const store = createAnalyticsStore({ dbPath: ":memory:" });
    await store.recordEvent({
      employee_id: "emp-001",
      tools_used: "search_policies",
      answered_idk: true,
      model_busy: false,
      latency_ms: 100
    });
    await store.recordEvent({
      employee_id: "emp-002",
      tools_used: "get_leave_balance",
      answered_idk: false,
      model_busy: true,
      latency_ms: 200
    });

    const stats = await store.getAnalytics();
    expect(stats.total_questions).toBe(2);
    expect(stats.idk_count).toBe(1);
    expect(stats.idk_rate).toBeNull();
    expect(stats.model_busy_count).toBe(1);
    expect(stats.model_busy_rate).toBeNull();
    expect(stats.avg_latency_ms).toBe(150);
  });

  it("computes rates, p95 latency, per-tool counts, and 14-day counts on seeded DB without employee_ids", async () => {
    const { app, analyticsStore } = makeAnalyticsTestApp();
    const admin = await loginAs(app, "admin", "admin123");

    const now = new Date();
    const todayIso = now.toISOString();
    const yesterday = new Date(now);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const yesterdayIso = yesterday.toISOString();

    const latencies = [10, 20, 30, 40, 50, 60, 70, 80, 90, 1000];
    for (let i = 0; i < latencies.length; i += 1) {
      const id = await analyticsStore.recordEvent({
        employee_id: i % 2 === 0 ? "emp-001" : "emp-002",
        tools_used: i < 6 ? "search_policies" : "get_leave_balance",
        answered_idk: i < 2,
        model_busy: i === 9,
        latency_ms: latencies[i],
        timestamp: i < 7 ? todayIso : yesterdayIso
      });
      if (i === 0) await analyticsStore.submitFeedback({ event_id: id, employee_id: "emp-001", rating: 1 });
      if (i === 1) await analyticsStore.submitFeedback({ event_id: id, employee_id: "emp-002", rating: -1 });
    }

    const res = await admin.get("/admin/analytics");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      total_questions: 10,
      questions_per_tool: { search_policies: 6, get_leave_balance: 4 },
      idk_count: 2,
      idk_rate: 0.2,
      model_busy_count: 1,
      model_busy_rate: 0.1,
      thumbs_up: 1,
      thumbs_down: 1,
      avg_latency_ms: 145,
      p95_latency_ms: 1000
    });
    expect(res.body.per_day).toHaveLength(14);
    expect(res.body.per_day[13].count).toBe(7);
    expect(res.body.per_day[12].count).toBe(3);

    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain("emp-001");
    expect(serialized).not.toContain("emp-002");
  });
});
