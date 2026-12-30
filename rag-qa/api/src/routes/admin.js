import { Router } from "express";

export function createAdminRouter({ requireAuth, requireRole, leaveService, claimService }) {
  const router = Router();

  router.get("/admin/summary", requireAuth, requireRole("hr_admin"), (req, res) => {
    const employees = leaveService.listEmployees();
    const claims = claimService.listClaims();
    const claims_by_status = { draft: 0, submitted: 0, cancelled: 0 };
    for (const c of claims) {
      if (Object.hasOwn(claims_by_status, c.status)) {
        claims_by_status[c.status] += 1;
      }
    }

    return res.json({
      total_employees: employees.length,
      total_claims: claims.length,
      claims_by_status
    });
  });

  return router;
}
