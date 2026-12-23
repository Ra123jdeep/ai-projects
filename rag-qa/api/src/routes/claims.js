import { Router } from "express";
import { ClaimError } from "../services/claimService.js";

export function createClaimsRouter({ claimService }) {
  const router = Router();

  router.post("/claims/:id/confirm", (req, res, next) => {
    try {
      const claim = claimService.confirmClaim(req.params.id, req.body?.employee_id);
      return res.json({ claim });
    } catch (err) {
      if (err instanceof ClaimError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return next(err);
    }
  });

  router.post("/claims/:id/cancel", (req, res, next) => {
    try {
      const claim = claimService.cancelClaim(req.params.id, req.body?.employee_id);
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
