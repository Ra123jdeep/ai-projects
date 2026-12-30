import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/services/agentService.js";
import { createClaimService } from "../src/services/claimService.js";
import { createLeaveService } from "../src/services/leaveService.js";
import {
  createOrgService,
  MAX_ORG_DEPTH,
  OrgError,
  validateOrgGraph
} from "../src/services/orgService.js";
import { createToolRunner } from "../src/services/toolRunner.js";
import { FakeLlmProvider } from "./fakeLlmProvider.js";

describe("People Graph (lite) orgService & get_org_info", () => {
  it("validates people.json on startup and rejects cycles, missing managers, two roots, and duplicate ids", () => {
    // Valid default file
    expect(() => createOrgService()).not.toThrow();

    // Duplicate id
    expect(() =>
      validateOrgGraph([
        { id: "a", name: "A", title: "CEO", team: "Exec", manager_id: null },
        { id: "a", name: "B", title: "VP", team: "Eng", manager_id: "a" }
      ])
    ).toThrow(/duplicate id/i);

    // Two roots
    expect(() =>
      validateOrgGraph([
        { id: "a", name: "A", title: "CEO", team: "Exec", manager_id: null },
        { id: "b", name: "B", title: "CEO2", team: "Exec", manager_id: null }
      ])
    ).toThrow(/expected exactly 1 root/i);

    // Missing manager
    expect(() =>
      validateOrgGraph([
        { id: "a", name: "A", title: "CEO", team: "Exec", manager_id: null },
        { id: "b", name: "B", title: "VP", team: "Eng", manager_id: "missing-id" }
      ])
    ).toThrow(/missing manager_id/i);

    // Cycle
    expect(() =>
      validateOrgGraph([
        { id: "root", name: "R", title: "CEO", team: "Exec", manager_id: null },
        { id: "a", name: "A", title: "M1", team: "Eng", manager_id: "b" },
        { id: "b", name: "B", title: "M2", team: "Eng", manager_id: "a" }
      ])
    ).toThrow(/cycle/i);
  });

  it("answers all 4 query types without returning other people's ids, salary, or leave data", () => {
    const org = createOrgService();

    // Asha (emp-001)
    const mgr = org.getOrgInfo("emp-001", { query: "my_manager" });
    expect(mgr.manager).toEqual({
      name: "Kavita Joshi",
      title: "Engineering Manager",
      team: "Engineering"
    });

    const team = org.getOrgInfo("emp-001", { query: "my_team" });
    expect(team.members).toEqual([{ name: "Devika Menon", title: "Software Engineer" }]);

    const reports = org.getOrgInfo("emp-001", { query: "my_direct_reports" });
    expect(reports.reports).toEqual([]);

    const chain = org.getOrgInfo("emp-001", { query: "my_reporting_chain" });
    expect(chain.chain).toEqual([
      { name: "Kavita Joshi", title: "Engineering Manager" },
      { name: "Vikram Sethi", title: "VP of Engineering" },
      { name: "Meera Iyer", title: "Chief Executive Officer" }
    ]);

    // Root (emp-000) has no manager and empty reporting chain
    expect(org.getOrgInfo("emp-000", { query: "my_manager" }).manager).toBeNull();
    expect(org.getOrgInfo("emp-000", { query: "my_reporting_chain" }).chain).toEqual([]);

    // Manager (emp-020) has direct reports
    const mgrReports = org.getOrgInfo("emp-020", { query: "my_direct_reports" });
    expect(mgrReports.reports.map((r) => r.name)).toEqual(["Asha Rao", "Devika Menon"]);

    // Never leaks ids, salary, or leave
    const serialized = JSON.stringify([mgr, team, reports, chain, mgrReports]);
    expect(serialized).not.toMatch(/emp-\d+|salary|annual_leave|sick_leave/);
  });

  it("rejects invalid query values and extra fields such as name or target_id", () => {
    const org = createOrgService();

    expect(() => org.getOrgInfo("emp-001", { query: "everyone" })).toThrow(OrgError);
    expect(() =>
      org.getOrgInfo("emp-001", { query: "my_manager", name: "Rohan" })
    ).toThrow(/Unexpected field/i);
  });

  it("enforces MAX_ORG_DEPTH = 10 on a deliberately cyclic test graph", () => {
    const cyclic = Array.from({ length: 15 }, (_, idx) => ({
      id: `n-${idx}`,
      name: `Person ${idx}`,
      title: "Engineer",
      team: "Eng",
      manager_id: `n-${(idx + 1) % 15}`
    }));

    const org = createOrgService({ peopleData: cyclic, skipValidation: true });
    const res = org.getOrgInfo("n-0", { query: "my_reporting_chain" });
    expect(res.chain.length).toBeLessThanOrEqual(MAX_ORG_DEPTH);
    expect(res.chain.length).toBe(MAX_ORG_DEPTH);
  });

  it("overrides model-supplied employee_id on get_org_info and records it in trace", async () => {
    const fakeLlm = new FakeLlmProvider([
      {
        stopReason: "tool_use",
        text: "",
        toolCalls: [
          {
            id: "t1",
            name: "get_org_info",
            input: { query: "my_manager", employee_id: "emp-002" }
          }
        ]
      },
      {
        stopReason: "end_turn",
        text: "Your manager is Kavita Joshi.",
        toolCalls: []
      }
    ]);

    const agent = createAgentService({
      llmProvider: fakeLlm,
      toolRunner: createToolRunner({
        ragClient: { async searchPolicies() { return { answer: "I don't know.", sources: [] }; } },
        leaveService: createLeaveService(),
        claimService: createClaimService(),
        orgService: createOrgService()
      })
    });

    const result = await agent.chat({
      employee_id: "emp-001",
      message: "Who is my manager?"
    });

    expect(result.tool_calls[0].input.employee_id).toBe("emp-001");
    expect(result.tool_calls[0].output.manager.name).toBe("Kavita Joshi");
    expect(result.trace[0].employee_id_override).toEqual({
      model_asked: "emp-002",
      server_used: "emp-001"
    });
  });
});
