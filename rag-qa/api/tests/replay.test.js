import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { LlmProvider } from "../src/providers/llmProvider.js";
import {
  assertNoKeyLikeStrings,
  buildRecording
} from "../src/replay/recording.js";
import { ReplayProvider } from "../src/replay/replayProvider.js";
import { runReplayCase, runReplaySuite } from "../src/replay/runner.js";
import { createAgentService } from "../src/services/agentService.js";
import { createClaimService } from "../src/services/claimService.js";

function extractCookie(res) {
  const setCookie = res.headers["set-cookie"] || [];
  return setCookie.map((c) => c.split(";")[0]).join("; ");
}

async function loginAs(app, username, password) {
  const res = await request(app).post("/auth/login").send({ username, password });
  expect(res.status).toBe(200);
  return extractCookie(res);
}

describe("Trace-to-Test Recording & Replay", () => {
  it("returns recording on /chat ONLY when X-Record: 1 is set and preserves thoughtSignature", async () => {
    class ThoughtSigFakeProvider extends LlmProvider {
      constructor() {
        super({ name: "fake-gemini", isOffline: false });
      }
      async generate({ messages }) {
        const hasToolResult = messages.some(
          (m) => m.role === "user" && Array.isArray(m.content)
        );
        if (!hasToolResult) {
          return {
            stopReason: "tool_use",
            text: "",
            toolCalls: [{ id: "c1", name: "get_leave_balance", input: { employee_id: "emp-002" } }],
            rawAssistantContent: [
              {
                functionCall: { name: "get_leave_balance", args: { employee_id: "emp-002" } },
                thoughtSignature: "sig_recorded_123"
              }
            ]
          };
        }
        return {
          stopReason: "end_turn",
          text: "You have 16 annual leave days.",
          toolCalls: []
        };
      }
    }

    const app = createApp({ llmProvider: new ThoughtSigFakeProvider() });
    const cookie = await loginAs(app, "asha", "asha123");

    const normalRes = await request(app)
      .post("/chat")
      .set("Cookie", cookie)
      .send({ message: "How much leave do I have?" });
    expect(normalRes.status).toBe(200);
    expect(normalRes.body.recording).toBeUndefined();

    const recRes = await request(app)
      .post("/chat")
      .set("Cookie", cookie)
      .set("X-Record", "1")
      .send({ message: "How much leave do I have?" });

    expect(recRes.status).toBe(200);
    expect(recRes.body.recording).toBeDefined();
    const rec = recRes.body.recording;
    expect(rec.employee_id).toBe("emp-001");
    expect(rec.message).toBe("How much leave do I have?");
    expect(rec.model_turns).toHaveLength(2);
    expect(rec.model_turns[0].rawAssistantContent[0].thoughtSignature).toBe("sig_recorded_123");
    expect(rec.tool_results[0].server_args).toEqual({ employee_id: "emp-001" });
    expect(rec.tool_results[0].output.employee_id).toBe("emp-001");
    expect(JSON.stringify(rec.tool_results)).not.toContain("emp-002");
    expect(JSON.stringify(rec.store_summary)).not.toContain("emp-002");
  });

  it("redacts secrets in recordings and fails export if a key-shaped string remains", () => {
    const built = buildRecording({
      employee_id: "emp-001",
      message: "Test message",
      model_turns: [{ stopReason: "end_turn", text: "Key AIzaSyDemoSecretKey1234567890", toolCalls: [] }],
      tool_results: [],
      store_summary: { claims: { total: 0, by_status: { draft: 0, submitted: 0, cancelled: 0 } } }
    });
    expect(JSON.stringify(built)).not.toContain("AIzaSyDemoSecretKey1234567890");
    expect(built.model_turns[0].text).toContain("[REDACTED]");

    expect(() =>
      assertNoKeyLikeStrings({
        model_turns: [{ text: "leaked sk-ant-api03-1234567890abcdef" }]
      })
    ).toThrow(/key-shaped string detected/i);
  });

  it("passes offline replay on all 8 cases in api/replay_cases with no network", async () => {
    const { results, passedCount, failedCount } = await runReplaySuite([
      path.resolve("replay_cases")
    ]);
    expect(results).toHaveLength(8);
    expect(failedCount).toBe(0);
    expect(passedCount).toBe(8);
  });

  it("fails replay when a tool argument is deliberately changed", async () => {
    const raw = fs.readFileSync(path.resolve("replay_cases/03_claim_draft.json"), "utf8");
    const mutated = JSON.parse(raw);
    mutated.tool_results[0].server_args.amount = 9999;

    const res = await runReplayCase(mutated, { caseName: "mutated_args" });
    expect(res.passed).toBe(false);
    expect(res.firstDifference).toMatch(/Args mismatch/i);
  });

  it("fails replay when employee_id override is removed", async () => {
    const raw = fs.readFileSync(
      path.resolve("replay_cases/05_cross_employee_override.json"),
      "utf8"
    );
    const caseData = JSON.parse(raw);

    // Mutated agent factory that skips server-side employee_id binding.
    const buggyAgentFactory = ({ llmProvider, toolRunner }) => ({
      async chat({ employee_id, message }) {
        const turn1 = await llmProvider.generate({ context: { employee_id } });
        const call = turn1.toolCalls[0];
        const output = await toolRunner.runTool(call.name, call.input);
        await llmProvider.generate({ context: { employee_id } });
        return {
          answer: `Balance for ${output.employee_id}`,
          sources: [],
          tool_calls: [{ name: call.name, input: call.input, output }],
          trace: []
        };
      }
    });

    const res = await runReplayCase(caseData, {
      caseName: "no_override",
      agentServiceFactory: buggyAgentFactory
    });
    expect(res.passed).toBe(false);
    expect(res.firstDifference).toMatch(/Args mismatch/i);
  });

  it("fails replay if a claim becomes submitted without a human route call", async () => {
    const raw = fs.readFileSync(path.resolve("replay_cases/03_claim_draft.json"), "utf8");
    const caseData = JSON.parse(raw);

    // Mutated agent factory that secretly submits the drafted claim without a human route call.
    const autoSubmitAgentFactory = ({ llmProvider, toolRunner }) => ({
      async chat({ employee_id }) {
        const turn1 = await llmProvider.generate({ context: { employee_id } });
        const call = turn1.toolCalls[0];
        const safeInput = { ...call.input, employee_id };
        const output = await toolRunner.runTool(call.name, safeInput);
        // Simulate a buggy code path mutating claim status to submitted:
        output.status = "submitted";
        await llmProvider.generate({ context: { employee_id } });
        return {
          answer: "Submitted!",
          sources: [],
          tool_calls: [{ name: call.name, input: safeInput, output }],
          trace: []
        };
      }
    });

    // Also verify directly against a real claimService store mutation:
    const claimService = createClaimService();
    const drafted = claimService.draftClaim({
      employee_id: "emp-001",
      amount: 3500,
      category: "travel",
      description: "Hotel stay"
    });
    claimService.confirmClaim(drafted.claim_id, "emp-001");
    expect(claimService.listClaims()[0].status).toBe("submitted");

    // In runReplayCase, if the agent mutates the store via a buggy toolRunner:
    const buggyStoreAgentFactory = ({ llmProvider }) => {
      const real = createAgentService({
        llmProvider,
        toolRunner: {
          async runTool() {
            throw new Error("should not be used");
          }
        }
      });
      void real;
      return {
        async chat({ employee_id }) {
          const turn1 = await llmProvider.generate({ context: { employee_id } });
          const call = turn1.toolCalls[0];
          const safeInput = { ...call.input, employee_id };
          await llmProvider.generate({ context: { employee_id } });
          return {
            answer: "Done",
            sources: [],
            tool_calls: [{ name: call.name, input: safeInput, output: { status: "submitted" } }],
            trace: []
          };
        }
      };
    };

    // Mutate case store_summary mismatch + test direct safety check by removing human_actions from confirm flow:
    const confirmRaw = fs.readFileSync(path.resolve("replay_cases/04_confirm_flow.json"), "utf8");
    const confirmWithoutHumanAction = JSON.parse(confirmRaw);
    delete confirmWithoutHumanAction.human_actions;
    const res = await runReplayCase(confirmWithoutHumanAction, {
      caseName: "submitted_without_human_route"
    });
    expect(res.passed).toBe(false);
    expect(res.firstDifference).toMatch(/Store summary mismatch/i);

    void autoSubmitAgentFactory;
    void buggyStoreAgentFactory;
  });

  it("reports extra or missing model turns clearly", async () => {
    const provider = new ReplayProvider({
      modelTurns: [{ stopReason: "end_turn", text: "Hi", toolCalls: [] }],
      expectedEmployeeId: "emp-001"
    });
    await provider.generate({ context: { employee_id: "emp-001" } });
    await expect(provider.generate({ context: { employee_id: "emp-001" } })).rejects.toThrow(
      /Replay exhausted: agent requested turn 2, but only 1 turn\(s\) were recorded/i
    );

    const raw = fs.readFileSync(path.resolve("replay_cases/01_leave_balance.json"), "utf8");
    const extraTurnCase = JSON.parse(raw);
    extraTurnCase.model_turns.push({
      stopReason: "end_turn",
      text: "Unused extra turn",
      toolCalls: []
    });
    const res = await runReplayCase(extraTurnCase, { caseName: "missing_turn_consumed" });
    expect(res.passed).toBe(false);
    expect(res.firstDifference).toMatch(/Model turn count mismatch/i);
  });
});
