import crypto from "node:crypto";

export class ClaimError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Manages expense claims in memory.
 * Rule: draftClaim() only creates a "draft" claim. Submitting requires confirmClaim().
 */
export function createClaimService() {
  const claims = new Map();

  return {
    draftClaim({ employee_id, amount, category, description }) {
      if (!employee_id || typeof employee_id !== "string" || !employee_id.trim()) {
        throw new ClaimError(400, "employee_id is required");
      }
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
        throw new ClaimError(400, "amount must be a positive number");
      }
      if (!category || typeof category !== "string" || !category.trim()) {
        throw new ClaimError(400, "category is required");
      }
      if (!description || typeof description !== "string" || !description.trim()) {
        throw new ClaimError(400, "description is required");
      }

      const claim = {
        claim_id: `clm-${crypto.randomUUID().slice(0, 8)}`,
        employee_id: employee_id.trim(),
        amount,
        category: category.trim(),
        description: description.trim(),
        status: "draft", // Never submitted automatically; requires explicit POST /claims/:id/confirm
        created_at: new Date().toISOString(),
        submitted_at: null
      };

      claims.set(claim.claim_id, claim);
      return { ...claim };
    },

    confirmClaim(claimId) {
      const claim = claims.get(claimId);
      if (!claim) {
        throw new ClaimError(404, `Claim '${claimId}' not found`);
      }
      if (claim.status !== "draft") {
        throw new ClaimError(
          400,
          `Claim '${claimId}' cannot be confirmed because its status is '${claim.status}'`
        );
      }

      claim.status = "submitted";
      claim.submitted_at = new Date().toISOString();
      return { ...claim };
    },

    cancelClaim(claimId) {
      const claim = claims.get(claimId);
      if (!claim) {
        throw new ClaimError(404, `Claim '${claimId}' not found`);
      }
      if (claim.status !== "draft") {
        throw new ClaimError(
          400,
          `Claim '${claimId}' cannot be cancelled because its status is '${claim.status}'`
        );
      }

      claim.status = "cancelled";
      return { ...claim };
    },

    getClaim(claimId) {
      const claim = claims.get(claimId);
      return claim ? { ...claim } : null;
    }
  };
}
