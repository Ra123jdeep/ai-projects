import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { AGENT_TOOLS } from "../src/providers/llmProvider.js";
import { OfflineLlmProvider } from "../src/providers/offlineProvider.js";
import { createAgentService } from "../src/services/agentService.js";
import { createAuthService } from "../src/services/authService.js";
import { createClaimService } from "../src/services/claimService.js";
import { createLeaveRequestService, LeaveRequestError } from "../src/services/leaveRequestService.js";
import { createLeaveService } from "../src/services/leaveService.js";
import { createOrgService } from "../src/services/orgService.js";
import { createToolRunner } from "../src/services/toolRunner.js";
import { FakeLlmProvider } from "./fakeLlmProvider.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EMPLOYEES_PATH = path.resolve(__dirname, "../data/employees.json");

describe("Leave request state machine, tool, and approval routes", () => {
  const fixedNow = () => new Date("2026-12-30T10:00:00.000Z");

  it("never registers any tool that can submit, approve, or reject past 'draft'", () => {
    const forbiddenNames = ["submit", "approve", "reject", "decide"];
    for (const tool of AGENT_TOOLS) {
      for (const word of forbiddenNames) {
        expect(tool.name.toLowerCase()).not.toContain(word);
      }
    }
  });

  it("validates dates, calendar validity, past dates, >30 days, leave_type, reason, overlaps, and balance", () => {
    const leaveService = createLeaveService();
    const orgService = createOrgService();
    const svc = createLeaveRequestService({ leaveService, orgService, nowFn: fixedNow });

    // Invalid calendar date (Feb 30)
    expect(() =>
      svc.draftRequest({
        employee_id: "emp-001",
        start_date: "2027-02-30",
        end_date: "2027-03-01",
        leave_type: "annual",
        reason: "Trip"
      })
    ).toThrow(/valid YYYY-MM-DD/i);

    // End before start
    expect(() =>
      svc.draftRequest({
        employee_id: "emp-001",
        start_date: "2027-01-10",
        end_date: "2027-01-05",
        leave_type: "annual",
        reason: "Trip"
      })
    ).toThrow(/on or after/i);

    // Start in the past
    expect(() =>
      svc.draftRequest({
        employee_id: "emp-001",
        start_date: "2026-12-01",
        end_date: "2026-12-02",
        leave_type: "annual",
        reason: "Past"
      })
    ).toThrow(/in the past/i);

    // Exceeds 30 calendar days
    expect(() =>
      svc.draftRequest({
        employee_id: "emp-001",
        start_date: "2027-01-01",
        end_date: "2027-02-05",
        leave_type: "annual",
        reason: "Too long"
      })
    ).toThrow(/30 calendar days/i);

    // Invalid leave_type & >200 char reason
    expect(() =>
      svc.draftRequest({
        employee_id: "emp-001",
        start_date: "2027-01-05",
        end_date: "2027-01-06",
        leave_type: "unpaid",
        reason: "Test"
      })
    ).toThrow(/leave_type/i);

    expect(() =>
      svc.draftRequest({
        employee_id: "emp-001",
        start_date: "2027-01-05",
        end_date: "2027-01-06",
        leave_type: "annual",
        reason: "x".repeat(201)
      })
    ).toThrow(/200 characters/i);

    // Exceeds remaining balance (emp-003 has 8 annual days)
    expect(() =>
      svc.draftRequest({
        employee_id: "emp-003",
        start_date: "2027-01-01",
        end_date: "2027-01-10",
        leave_type: "annual",
        reason: "10 days"
      })
    ).toThrow(/Insufficient annual leave balance/i);
  });

  it("enforces state transitions, overlap check, idempotent decisions, and leaves employees.json untouched", () => {
    const beforeEmployees = fs.readFileSync(EMPLOYEES_PATH, "utf-8");
    const leaveService = createLeaveService();
    const orgService = createOrgService();
    const svc = createLeaveRequestService({ leaveService, orgService, nowFn: fixedNow });

    const r1 = svc.draftRequest({
      employee_id: "emp-001",
      start_date: "2027-01-10",
      end_date: "2027-01-12",
      leave_type: "annual",
      reason: "Family trip"
    });
    expect(r1.days).toBe(3); // Calendar days inclusive
    expect(r1.status).toBe("draft");

    // Cannot approve before submit
    expect(() => svc.decideRequest(r1.id, "emp-020", "approved")).toThrow(LeaveRequestError);

    // Submit records manager (emp-020)
    const submitted = svc.submitRequest(r1.id, "emp-001");
    expect(submitted.status).toBe("submitted");
    expect(submitted.manager_id).toBe("emp-020");

    // Overlapping request is rejected
    expect(() =>
      svc.draftRequest({
        employee_id: "emp-001",
        start_date: "2027-01-11",
        end_date: "2027-01-13",
        leave_type: "annual",
        reason: "Overlap"
      })
    ).toThrow(/overlap/i);

    // Approve is idempotent and final
    const approved1 = svc.decideRequest(r1.id, "emp-020", "approved");
    const approved2 = svc.decideRequest(r1.id, "emp-020", "approved");
    expect(approved1.status).toBe("approved");
    expect(approved2.decided_at).toBe(approved1.decided_at);

    // Cannot reject or cancel after approved
    expect(() => svc.decideRequest(r1.id, "emp-020", "rejected")).toThrow(/final|status 'approved'/i);
    expect(() => svc.cancelRequest(r1.id, "emp-001")).toThrow(/final status/i);

    // employees.json is unchanged
    expect(fs.readFileSync(EMPLOYEES_PATH, "utf-8")).toBe(beforeEmployees);
  });

  it("blocks self-approval even if bad org data sets someone as their own manager", () => {
    const leaveService = createLeaveService();
    const badOrg = createOrgService({
      peopleData: [
        { id: "emp-001", name: "Asha Rao", title: "Eng", team: "Eng", manager_id: "emp-001" }
      ],
      skipValidation: true
    });
    const svc = createLeaveRequestService({ leaveService, orgService: badOrg, nowFn: fixedNow });
    const draft = svc.draftRequest({
      employee_id: "emp-001",
      start_date: "2027-02-01",
      end_date: "2027-02-02",
      leave_type: "annual",
      reason: "Test"
    });
    svc.submitRequest(draft.id, "emp-001");
    expect(() => svc.decideRequest(draft.id, "emp-001", "approved")).toThrow(/Self-approval/i);
  });

  it("enforces HTTP routes: submit, inbox (managers only), approve/reject (assigned manager only, not hr_admin)", async () => {
    const leaveService = createLeaveService();
    const orgService = createOrgService();
    const leaveRequestService = createLeaveRequestService({
      leaveService,
      orgService,
      nowFn: fixedNow
    });
    const authSecret = "unit-test-secret";
    const authService = createAuthService({ authSecret });

    const app = createApp({
      llmProvider: new OfflineLlmProvider(),
      ragClient: { async searchPolicies() { return { answer: "I don't know.", sources: [] }; }, async checkHealth() { return { ok: true }; } },
      leaveService,
      orgService,
      leaveRequestService,
      authSecret
    });

    const ashaCookie = `hr_session=${authService.signToken({
      username: "asha",
      employee_id: "emp-001",
      name: "Asha Rao",
      role: "employee"
    })}`;
    const kavitaCookie = `hr_session=${authService.signToken({
      username: "kavita",
      employee_id: "emp-020",
      name: "Kavita Joshi",
      role: "employee"
    })}`;
    const otherMgrCookie = `hr_session=${authService.signToken({
      username: "siddharth",
      employee_id: "emp-021",
      name: "Siddharth Roy",
      role: "employee"
    })}`;
    const adminCookie = `hr_session=${authService.signToken({
      username: "admin",
      employee_id: "emp-admin",
      name: "HR Admin",
      role: "hr_admin"
    })}`;

    const draft = leaveRequestService.draftRequest({
      employee_id: "emp-001",
      start_date: "2027-03-01",
      end_date: "2027-03-02",
      leave_type: "annual",
      reason: "Personal"
    });

    // Non-owner cannot submit
    const wrongSubmit = await request(app)
      .post(`/leave/${draft.id}/submit`)
      .set("Cookie", [kavitaCookie]);
    expect(wrongSubmit.status).toBe(403);

    // Owner submits
    const okSubmit = await request(app)
      .post(`/leave/${draft.id}/submit`)
      .set("Cookie", [ashaCookie]);
    expect(okSubmit.status).toBe(200);
    expect(okSubmit.body.leave_request.status).toBe("submitted");

    // Non-manager cannot view inbox
    const ashaInbox = await request(app).get("/leave/inbox").set("Cookie", [ashaCookie]);
    expect(ashaInbox.status).toBe(403);

    // Assigned manager sees only their direct reports
    const kavitaInbox = await request(app).get("/leave/inbox").set("Cookie", [kavitaCookie]);
    expect(kavitaInbox.status).toBe(200);
    expect(kavitaInbox.body.requests).toHaveLength(1);
    expect(kavitaInbox.body.requests[0]).toMatchObject({
      id: draft.id,
      name: "Asha Rao",
      days: 2,
      leave_type: "annual"
    });

    // Other manager sees empty inbox and cannot approve
    const otherInbox = await request(app).get("/leave/inbox").set("Cookie", [otherMgrCookie]);
    expect(otherInbox.status).toBe(200);
    expect(otherInbox.body.requests).toEqual([]);
    const otherApprove = await request(app)
      .post(`/leave/${draft.id}/approve`)
      .set("Cookie", [otherMgrCookie]);
    expect(otherApprove.status).toBe(403);

    // hr_admin has no special approval right
    const adminApprove = await request(app)
      .post(`/leave/${draft.id}/approve`)
      .set("Cookie", [adminCookie]);
    expect(adminApprove.status).toBe(403);

    // Assigned manager approves
    const okApprove = await request(app)
      .post(`/leave/${draft.id}/approve`)
      .set("Cookie", [kavitaCookie]);
    expect(okApprove.status).toBe(200);
    expect(okApprove.body.leave_request.status).toBe("approved");
  });

  it("overrides model-supplied employee_id on draft_leave_request and records it in trace", async () => {
    const leaveService = createLeaveService();
    const orgService = createOrgService();
    const leaveRequestService = createLeaveRequestService({
      leaveService,
      orgService,
      nowFn: fixedNow
    });

    const fakeLlm = new FakeLlmProvider([
      {
        stopReason: "tool_use",
        text: "",
        toolCalls: [
          {
            id: "t1",
            name: "draft_leave_request",
            input: {
              employee_id: "emp-002",
              start_date: "2027-04-01",
              end_date: "2027-04-02",
              leave_type: "annual",
              reason: "Holiday"
            }
          }
        ]
      },
      { stopReason: "end_turn", text: "Drafted leave request.", toolCalls: [] }
    ]);

    const agent = createAgentService({
      llmProvider: fakeLlm,
      toolRunner: createToolRunner({
        ragClient: { async searchPolicies() { return { answer: "I don't know.", sources: [] }; } },
        leaveService,
        claimService: createClaimService(),
        orgService,
        leaveRequestService
      })
    });

    const result = await agent.chat({
      employee_id: "emp-001",
      message: "Draft leave"
    });

    expect(result.tool_calls[0].output.employee_id).toBe("emp-001");
    expect(result.tool_calls[0].output.status).toBe("draft");
    expect(result.trace[0].employee_id_override).toEqual({
      model_asked: "emp-002",
      server_used: "emp-001"
    });
  });
});
