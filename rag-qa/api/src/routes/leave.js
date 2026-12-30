import { Router } from "express";
import { LeaveRequestError } from "../services/leaveRequestService.js";

export function createLeaveRouter({ leaveRequestService, requireAuth }) {
  const router = Router();

  router.get("/leave/inbox", requireAuth, (req, res, next) => {
    try {
      const requests = leaveRequestService.getInbox(req.user.employee_id);
      return res.json({ requests });
    } catch (err) {
      if (err instanceof LeaveRequestError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return next(err);
    }
  });

  router.post("/leave/:id/submit", requireAuth, (req, res, next) => {
    try {
      const leave_request = leaveRequestService.submitRequest(
        req.params.id,
        req.user.employee_id
      );
      return res.json({ leave_request });
    } catch (err) {
      if (err instanceof LeaveRequestError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return next(err);
    }
  });

  router.post("/leave/:id/cancel", requireAuth, (req, res, next) => {
    try {
      const leave_request = leaveRequestService.cancelRequest(
        req.params.id,
        req.user.employee_id
      );
      return res.json({ leave_request });
    } catch (err) {
      if (err instanceof LeaveRequestError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return next(err);
    }
  });

  router.post("/leave/:id/approve", requireAuth, (req, res, next) => {
    try {
      const leave_request = leaveRequestService.decideRequest(
        req.params.id,
        req.user.employee_id,
        "approved"
      );
      return res.json({ leave_request });
    } catch (err) {
      if (err instanceof LeaveRequestError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return next(err);
    }
  });

  router.post("/leave/:id/reject", requireAuth, (req, res, next) => {
    try {
      const leave_request = leaveRequestService.decideRequest(
        req.params.id,
        req.user.employee_id,
        "rejected"
      );
      return res.json({ leave_request });
    } catch (err) {
      if (err instanceof LeaveRequestError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return next(err);
    }
  });

  return router;
}
