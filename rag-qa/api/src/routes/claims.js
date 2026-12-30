import { Router } from "express";
import { ClaimError } from "../services/claimService.js";

export function createClaimsRouter({ claimService, requireAuth }) {
  const router = Router();

  router.post("/claims/:id/confirm", requireAuth, (req, res, next) => {
    try {
      // employee_id comes ONLY from the verified auth token, never from req.body.
      const claim = claimService.confirmClaim(req.params.id, req.user.employee_id);
      return res.json({ claim });
    } catch (err) {
      if (err instanceof ClaimError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return next(err);
    }
  });

  router.post("/claims/:id/cancel", requireAuth, (req, res, next) => {
    try {
      // employee_id comes ONLY from the verified auth token, never from req.body.
      const claim = claimService.cancelClaim(req.params.id, req.user.employee_id);
      return res.json({ claim });
    } catch (err) {
      if (err instanceof ClaimError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return next(err);
    }
  });

  return router;
}
