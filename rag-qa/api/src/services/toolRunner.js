import { createLeaveRequestService } from "./leaveRequestService.js";
import { createOrgService } from "./orgService.js";

/**
 * Executes the 5 agent tools by delegating to the service layer.
 */
export function createToolRunner({
  ragClient,
  leaveService,
  claimService,
  orgService = createOrgService(),
  leaveRequestService = createLeaveRequestService({ leaveService, orgService })
}) {
  return {
    async runTool(name, input = {}) {
      switch (name) {
        case "search_policies":
          return ragClient.searchPolicies(input.query);

        case "get_leave_balance":
          return leaveService.getLeaveBalance(input.employee_id);

        case "draft_expense_claim":
          return claimService.draftClaim({
            employee_id: input.employee_id,
            amount: input.amount,
            category: input.category,
            description: input.description
          });

        case "get_org_info":
          return orgService.getOrgInfo(input.employee_id, input);

        case "draft_leave_request":
          return leaveRequestService.draftRequest({
            employee_id: input.employee_id,
            start_date: input.start_date,
            end_date: input.end_date,
            leave_type: input.leave_type,
            reason: input.reason
          });

        default:
          throw new Error(`Unknown tool: ${name}`);
      }
    }
  };
}
