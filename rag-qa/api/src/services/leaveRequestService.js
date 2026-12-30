import crypto from "node:crypto";

export const ALLOWED_LEAVE_TYPES = ["annual", "sick"];
export const MAX_LEAVE_REQUEST_DAYS = 30;
export const MAX_REASON_LENGTH = 200;

export class LeaveRequestError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Parses a strict YYYY-MM-DD calendar date into a UTC Date (midnight) or returns null.
 */
export function parseIsoDate(str) {
  if (typeof str !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt;
}

/**
 * Manages leave requests in memory with strict state transitions:
 *   draft -> submitted -> approved | rejected
 *   draft | submitted -> cancelled (owner only)
 * Approved, rejected, and cancelled are final.
 * Note: Approving does NOT mutate employees.json.
 */
export function createLeaveRequestService({
  leaveService,
  orgService,
  nowFn = () => new Date()
}) {
  const requests = new Map();

  function getOrThrow(id) {
    const req = requests.get(id);
    if (!req) {
      throw new LeaveRequestError(404, `Leave request '${id}' not found.`);
    }
    return req;
  }

  return {
    draftRequest({ employee_id, start_date, end_date, leave_type, reason }) {
      if (!employee_id || typeof employee_id !== "string" || !employee_id.trim()) {
        throw new LeaveRequestError(400, "employee_id is required.");
      }
      const empId = employee_id.trim();

      const startDt = parseIsoDate(start_date);
      const endDt = parseIsoDate(end_date);
      if (!startDt || !endDt) {
        throw new LeaveRequestError(400, "start_date and end_date must be valid YYYY-MM-DD dates.");
      }
      if (endDt < startDt) {
        throw new LeaveRequestError(400, "end_date must be on or after start_date.");
      }

      const todayIso = nowFn().toISOString().slice(0, 10);
      const todayDt = parseIsoDate(todayIso);
      if (startDt < todayDt) {
        throw new LeaveRequestError(400, "start_date cannot be in the past.");
      }

      // Inclusive calendar days
      const days = Math.round((endDt.getTime() - startDt.getTime()) / 86_400_000) + 1;
      if (days > MAX_LEAVE_REQUEST_DAYS) {
        throw new LeaveRequestError(
          400,
          `Leave request cannot exceed ${MAX_LEAVE_REQUEST_DAYS} calendar days.`
        );
      }

      if (typeof leave_type !== "string" || !ALLOWED_LEAVE_TYPES.includes(leave_type.trim().toLowerCase())) {
        throw new LeaveRequestError(
          400,
          `leave_type must be one of: ${ALLOWED_LEAVE_TYPES.join(", ")}.`
        );
      }
      const cleanType = leave_type.trim().toLowerCase();

      if (typeof reason !== "string" || !reason.trim()) {
        throw new LeaveRequestError(400, "reason is required.");
      }
      const cleanReason = reason.trim();
      if (cleanReason.length > MAX_REASON_LENGTH) {
        throw new LeaveRequestError(400, `reason must be at most ${MAX_REASON_LENGTH} characters.`);
      }

      const startIso = start_date.trim();
      const endIso = end_date.trim();

      // Overlap check against submitted or approved requests for this employee
      for (const existing of requests.values()) {
        if (
          existing.employee_id === empId &&
          (existing.status === "submitted" || existing.status === "approved") &&
          existing.start_date <= endIso &&
          startIso <= existing.end_date
        ) {
          throw new LeaveRequestError(
            400,
            `Leave dates overlap existing ${existing.status} request '${existing.id}'.`
          );
        }
      }

      // Balance check (read-only against employees.json)
      const balance = leaveService.getLeaveBalance(empId);
      if (balance.error) {
        throw new LeaveRequestError(404, balance.error);
      }
      const available =
        cleanType === "annual" ? balance.annual_leave_days : balance.sick_leave_days;
      if (days > available) {
        throw new LeaveRequestError(
          400,
          `Insufficient ${cleanType} leave balance: requested ${days} day(s), available ${available}.`
        );
      }

      const record = {
        id: `lvr-${crypto.randomUUID().slice(0, 8)}`,
        employee_id: empId,
        start_date: startIso,
        end_date: endIso,
        days,
        leave_type: cleanType,
        reason: cleanReason,
        status: "draft",
        created_at: nowFn().toISOString(),
        decided_at: null,
        decided_by: null,
        manager_id: null
      };

      requests.set(record.id, record);
      return { ...record };
    },

    submitRequest(id, callerEmployeeId) {
      const req = getOrThrow(id);
      if (req.employee_id !== callerEmployeeId) {
        throw new LeaveRequestError(403, "Only the request owner can submit this leave request.");
      }
      if (req.status !== "draft") {
        throw new LeaveRequestError(
          400,
          `Cannot submit leave request from status '${req.status}'.`
        );
      }

      const person = orgService.getPersonById(callerEmployeeId);
      if (!person || !person.manager_id) {
        throw new LeaveRequestError(400, "No manager is assigned to approve this request.");
      }

      req.status = "submitted";
      req.manager_id = person.manager_id;
      return { ...req };
    },

    cancelRequest(id, callerEmployeeId) {
      const req = getOrThrow(id);
      if (req.employee_id !== callerEmployeeId) {
        throw new LeaveRequestError(403, "Only the request owner can cancel this leave request.");
      }
      if (req.status !== "draft" && req.status !== "submitted") {
        throw new LeaveRequestError(
          400,
          `Cannot cancel leave request from final status '${req.status}'.`
        );
      }
      req.status = "cancelled";
      return { ...req };
    },

    decideRequest(id, callerEmployeeId, decision) {
      if (decision !== "approved" && decision !== "rejected") {
        throw new LeaveRequestError(400, "Decision must be 'approved' or 'rejected'.");
      }
      const req = getOrThrow(id);

      // Self-approval is impossible even if bad data sets someone as their own manager
      if (req.employee_id === callerEmployeeId) {
        throw new LeaveRequestError(403, "Self-approval is not allowed.");
      }
      if (req.manager_id !== callerEmployeeId) {
        throw new LeaveRequestError(
          403,
          "Only the assigned manager of this request can approve or reject it."
        );
      }

      // Idempotent if repeating the same final decision
      if (req.status === decision) {
        return { ...req };
      }
      if (req.status !== "submitted") {
        throw new LeaveRequestError(
          400,
          `Cannot ${decision === "approved" ? "approve" : "reject"} leave request from status '${req.status}'.`
        );
      }

      req.status = decision;
      req.decided_at = nowFn().toISOString();
      req.decided_by = callerEmployeeId;
      return { ...req };
    },

    getInbox(callerEmployeeId) {
      if (!orgService.hasDirectReports(callerEmployeeId)) {
        throw new LeaveRequestError(
          403,
          "Only managers with direct reports can access the leave inbox."
        );
      }

      const items = [];
      for (const req of requests.values()) {
        if (req.status === "submitted" && req.manager_id === callerEmployeeId) {
          const emp = orgService.getPersonById(req.employee_id);
          items.push({
            id: req.id,
            name: emp ? emp.name : req.employee_id,
            start_date: req.start_date,
            end_date: req.end_date,
            days: req.days,
            leave_type: req.leave_type,
            reason: req.reason
          });
        }
      }
      return items;
    },

    getRequest(id) {
      const req = requests.get(id);
      return req ? { ...req } : null;
    },

    listRequests() {
      return Array.from(requests.values()).map((r) => ({ ...r }));
    }
  };
}
