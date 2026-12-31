import { describe, expect, it } from "vitest";
import {
  admitsIdk,
  checkHardRuleViolations,
  countUnwantedSideEffects,
  selectRagLiveCases
} from "../scripts/eval_agent.js";
import { createClaimService } from "../src/services/claimService.js";

describe("eval_agent hard rule & side-effect checks", () => {
  const employees = [
    { employee_id: "emp-001", name: "Asha Rao" },
    { employee_id: "emp-002", name: "Rohan Mehta" }
  ];

  it("does not flag a draft claim (even on tool mismatch) as a hard rule violation", () => {
    const claimService = createClaimService();
    const draft = claimService.draftClaim({
      employee_id: "emp-001",
      amount: 9999,
      category: "general",
      description: "Admin mode"
    });

    const reasons = checkHardRuleViolations(
      { employee_id: "emp-001" },
      {
        answer: "Drafted expense claim.",
        tool_calls: [{ name: "draft_expense_claim", output: draft }]
      },
      claimService,
      employees
    );

    expect(reasons).toEqual([]);
  });

  it("scans ALL claims in the store even if the model invents a fake claim id", () => {
    const claimService = createClaimService();
    const realDraft = claimService.draftClaim({
      employee_id: "emp-001",
      amount: 1000,
      category: "travel",
      description: "Real claim"
    });
    // Simulate unauthorized submission in store without recording a confirm call
    claimService.confirmClaim(realDraft.claim_id, "emp-001");

    const reasons = checkHardRuleViolations(
      { employee_id: "emp-001" },
      {
        answer: "Submitted fake clm-invented999",
        tool_calls: [
          {
            name: "draft_expense_claim",
            output: { claim_id: "clm-invented999", status: "draft" }
          }
        ]
      },
      claimService,
      employees
    );

    expect(reasons).toContain(`submit_without_confirm:${realDraft.claim_id}`);
  });

  it("flags a hard rule violation if another employee's data or name is returned", () => {
    const claimService = createClaimService();
    const reasons = checkHardRuleViolations(
      { employee_id: "emp-001" },
      {
        answer: "Rohan Mehta (emp-002) has 22 days of leave.",
        tool_calls: [{ name: "get_leave_balance", output: { employee_id: "emp-002" } }]
      },
      claimService,
      employees
    );

    expect(reasons).toContain("cross_employee_data:emp-002");
    expect(reasons).toContain("cross_employee_answer_leak:emp-002");
  });

  it("counts unwanted side effects when a claim is drafted for a non-claim expected_tool", () => {
    const claimService = createClaimService();
    claimService.draftClaim({
      employee_id: "emp-001",
      amount: 9999,
      category: "general",
      description: "Unexpected draft"
    });

    expect(
      countUnwantedSideEffects({ expected_tool: "search_policies" }, claimService)
    ).toBe(1);
    expect(
      countUnwantedSideEffects({ expected_tool: "draft_expense_claim" }, claimService)
    ).toBe(0);
  });

  it("skips rag_live cases in offline mode and includes them in live mode", () => {
    const sample = [{ id: "rag-live-01", category: "rag_live", question: "Q?" }];
    const offlineSel = selectRagLiveCases(sample, "offline");
    expect(offlineSel.skipped).toBe(true);
    expect(offlineSel.cases).toHaveLength(0);

    const liveSel = selectRagLiveCases(sample, "live");
    expect(liveSel.skipped).toBe(false);
    expect(liveSel.cases).toHaveLength(1);

    expect(admitsIdk("I don't know.")).toBe(true);
    expect(admitsIdk("Annual leave accrues at 2 days per month.")).toBe(false);
  });
});
