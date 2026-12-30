import { Router } from "express";
import { FeedbackError } from "../services/analyticsStore.js";

export function createFeedbackRouter({ analyticsStore, requireAuth }) {
  const router = Router();

  router.post("/feedback", requireAuth, async (req, res, next) => {
    try {
      const { event_id, rating } = req.body || {};
      const result = await analyticsStore.submitFeedback({
        event_id,
        employee_id: req.user.employee_id,
        rating
      });
      return res.json(result);
    } catch (err) {
      if (err instanceof FeedbackError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return next(err);
    }
  });

  return router;
}
