import { describe, expect, it, vi } from "vitest";
import {
  ALLOWED_CLAIM_CATEGORIES,
  ClaimError,
  createClaimService,
  MAX_CLAIM_AMOUNT
} from "../src/services/claimService.js";
import { createLeaveService } from "../src/services/leaveService.js";
import { createRagClient } from "../src/services/ragClient.js";
import { createToolRunner } from "../src/services/toolRunner.js";

describe("Tools", () => {
  it("search_policies calls rag-service /ask and returns chunks with doc_id and chunk_id", async () => {
    const fakeFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        answer: "24 days of paid annual leave.",
        sources: [
          {
            doc_id: "leave_policy.txt",
            chunk_id: 0,
            score: 0.91,
            text: "Full-time employees receive 24 days of paid annual leave."
          }
        ]
      })
    }));

    const ragClient = createRagClient({ baseUrl: "http://rag-test:8000", fetchImpl: fakeFetch });
    const toolRunner = createToolRunner({
      ragClient,
      leaveService: createLeaveService(),
      claimService: createClaimService()
    });

    const result = await toolRunner.runTool("search_policies", { query: "annual leave" });
    expect(fakeFetch).toHaveBeenCalledWith(
      "http://rag-test:8000/ask",
      expect.objectContaining({ method: "POST" })
    );
    expect(result.sources[0]).toMatchObject({
      doc_id: "leave_policy.txt",
      chunk_id: 0
    });
  });

  it("get_leave_balance reads synthetic employees.json", () => {
    const leaveService = createLeaveService();
    const balance = leaveService.getLeaveBalance("emp-001");
    expect(balance).toMatchObject({
      employee_id: "emp-001",
      name: "Asha Rao",
      annual_leave_days: 16,
      sick_leave_days: 10
    });

    const missing = leaveService.getLeaveBalance("emp-999");
    expect(missing.error).toContain("not found");
  });

  it("draft_expense_claim only creates a draft and never submits", () => {
    const claimService = createClaimService();
    const claim = claimService.draftClaim({
      employee_id: "emp-001",
      amount: 4500,
      category: "travel",
      description: "Train ticket to Bengaluru"
    });

    expect(claim.status).toBe("draft");
    expect(claim.submitted_at).toBeNull();
    expect(claim.claim_id).toMatch(/^clm-/);
  });

  it("validates claim amount bounds and allowed categories", () => {
    const claimService = createClaimService();

    expect(() =>
      claimService.draftClaim({
        employee_id: "emp-001",
        amount: 0,
        category: "travel",
        description: "Zero amount"
      })
    ).toThrow(ClaimError);

    expect(() =>
      claimService.draftClaim({
        employee_id: "emp-001",
        amount: MAX_CLAIM_AMOUNT + 1,
        category: "travel",
        description: "Too large"
      })
    ).toThrow(ClaimError);

    expect(() =>
      claimService.draftClaim({
        employee_id: "emp-001",
        amount: 1200,
        category: "crypto",
        description: "Invalid category"
      })
    ).toThrow(`category must be one of: ${ALLOWED_CLAIM_CATEGORIES.join(", ")}`);
  });

  it("confirmClaim checks ownership, is idempotent, and errors clearly when missing", () => {
    const claimService = createClaimService();
    const draft = claimService.draftClaim({
      employee_id: "emp-001",
      amount: 1500,
      category: "meals",
      description: "Client lunch"
    });

    // Wrong employee cannot confirm
    expect(() => claimService.confirmClaim(draft.claim_id, "emp-002")).toThrow(
      /does not belong to employee/
    );

    // Missing claim throws 404
    expect(() => claimService.confirmClaim("clm-missing", "emp-001")).toThrow(
      /Claim 'clm-missing' not found/
    );

    // First confirm submits
    const first = claimService.confirmClaim(draft.claim_id, "emp-001");
    expect(first.status).toBe("submitted");
    expect(first.submitted_at).toBeTruthy();

    // Second confirm is idempotent (same submitted_at, no error)
    const second = claimService.confirmClaim(draft.claim_id, "emp-001");
    expect(second.status).toBe("submitted");
    expect(second.submitted_at).toBe(first.submitted_at);
  });
});
