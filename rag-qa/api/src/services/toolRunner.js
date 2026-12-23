/**
 * Executes the 3 agent tools by delegating to the service layer.
 */
export function createToolRunner({ ragClient, leaveService, claimService }) {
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

        default:
          throw new Error(`Unknown tool: ${name}`);
      }
    }
  };
}
