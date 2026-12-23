import { describe, expect, it, vi } from "vitest";
import { OfflineLlmProvider } from "../src/providers/offlineProvider.js";
import { createAgentService, MAX_AGENT_STEPS } from "../src/services/agentService.js";
import { createClaimService } from "../src/services/claimService.js";
import { createLeaveService } from "../src/services/leaveService.js";
import { createToolRunner } from "../src/services/toolRunner.js";
import { FakeLlmProvider } from "./fakeLlmProvider.js";

function makeFakeRagClient() {
  return {
    async searchPolicies(query) {
      if (query.includes("unknown")) {
        return { answer: "I don't know.", sources: [] };
      }
      return {
        answer: "Employees receive 24 days of paid annual leave.",
        sources: [
          {
            doc_id: "leave_policy.txt",
            chunk_id: 0,
            score: 0.88,
            text: "Full-time employees receive 24 days of paid annual leave."
          }
        ]
      };
    },
    async checkHealth() {
      return { ok: true, chunks: 12 };
    }
  };
}

describe("Agent loop", () => {
  it("executes a tool call and returns answer, sources, and tool_calls", async () => {
    const fakeLlm = new FakeLlmProvider([
      {
        stopReason: "tool_use",
        text: "",
        toolCalls: [{ id: "t1", name: "search_policies", input: { query: "annual leave" } }]
      },
      {
        stopReason: "end_turn",
        text: "Full-time employees get 24 days of annual leave (leave_policy.txt).",
        toolCalls: []
      }
    ]);

    const toolRunner = createToolRunner({
      ragClient: makeFakeRagClient(),
      leaveService: createLeaveService(),
      claimService: createClaimService()
    });
    const agent = createAgentService({ llmProvider: fakeLlm, toolRunner });

    const result = await agent.chat({
      employee_id: "emp-001",
      message: "How many days of annual leave do employees get?"
    });

    expect(result.answer).toContain("24 days");
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0].doc_id).toBe("leave_policy.txt");
    expect(result.tool_calls).toHaveLength(1);
    expect(result.tool_calls[0].name).toBe("search_policies");
  });

  it("enforces the MAX_AGENT_STEPS = 5 limit", async () => {
    const infiniteToolCalls = Array.from({ length: 10 }, (_, idx) => ({
      stopReason: "tool_use",
      text: "",
      toolCalls: [{ id: `t-${idx}`, name: "get_leave_balance", input: { employee_id: "emp-001" } }]
    }));

    const fakeLlm = new FakeLlmProvider(infiniteToolCalls);
    const toolRunner = createToolRunner({
      ragClient: makeFakeRagClient(),
      leaveService: createLeaveService(),
      claimService: createClaimService()
    });
    const agent = createAgentService({ llmProvider: fakeLlm, toolRunner });

    const result = await agent.chat({
      employee_id: "emp-001",
      message: "Loop forever"
    });

    expect(fakeLlm.calls).toHaveLength(MAX_AGENT_STEPS);
    expect(result.tool_calls).toHaveLength(MAX_AGENT_STEPS);
    expect(result.answer.toLowerCase()).toContain("maximum number of steps");
  });

  it("routes leave balance, expense claims, and policy questions in offline mode", async () => {
    const offlineLlm = new OfflineLlmProvider();
    const ragClient = makeFakeRagClient();
    vi.spyOn(ragClient, "searchPolicies");

    const toolRunner = createToolRunner({
      ragClient,
      leaveService: createLeaveService(),
      claimService: createClaimService()
    });
    const agent = createAgentService({ llmProvider: offlineLlm, toolRunner });

    const leaveRes = await agent.chat({
      employee_id: "emp-001",
      message: "How much leave do I have?"
    });
    expect(leaveRes.offline).toBe(true);
    expect(leaveRes.tool_calls[0].name).toBe("get_leave_balance");
    expect(leaveRes.answer).toContain("16 days of annual leave");

    const claimRes = await agent.chat({
      employee_id: "emp-001",
      message: "Draft an expense claim of 2500 rupees for hotel stay"
    });
    expect(claimRes.tool_calls[0].name).toBe("draft_expense_claim");
    expect(claimRes.tool_calls[0].output.status).toBe("draft");
    expect(claimRes.answer).toContain("Drafted expense claim");

    const policyRes = await agent.chat({
      employee_id: "emp-001",
      message: "What is the unknown policy?"
    });
    expect(policyRes.tool_calls[0].name).toBe("search_policies");
    expect(policyRes.answer).toBe("I don't know.");
  });
});
