import { LlmProvider } from "../providers/llmProvider.js";
import { withRetry } from "../providers/retry.js";

/**
 * Offline replay provider that plays back recorded model turns in order.
 * Fails with a clear message if the agent asks for more turns than recorded
 * or if the server context employee_id does not match the recorded case.
 */
export class ReplayProvider extends LlmProvider {
  constructor({ modelTurns = [], expectedEmployeeId = null } = {}) {
    super({ name: "replay", isOffline: true });
    this.modelTurns = Array.isArray(modelTurns) ? modelTurns : [];
    this.expectedEmployeeId = expectedEmployeeId;
    this.turnIndex = 0;
  }

  async generate({ context } = {}) {
    if (
      this.expectedEmployeeId &&
      context?.employee_id &&
      context.employee_id !== this.expectedEmployeeId
    ) {
      throw new Error(
        `Replay employee_id mismatch: expected '${this.expectedEmployeeId}', got '${context.employee_id}'`
      );
    }

    if (this.turnIndex >= this.modelTurns.length) {
      throw new Error(
        `Replay exhausted: agent requested turn ${this.turnIndex + 1}, but only ${this.modelTurns.length} turn(s) were recorded.`
      );
    }

    const turn = this.modelTurns[this.turnIndex];
    this.turnIndex += 1;

    const buildTurnResponse = () => ({
      stopReason: turn.stopReason,
      text: turn.text || "",
      toolCalls: JSON.parse(JSON.stringify(turn.toolCalls || [])),
      ...(turn.rawAssistantContent !== undefined
        ? { rawAssistantContent: JSON.parse(JSON.stringify(turn.rawAssistantContent)) }
        : {})
    });

    if (turn.simulate_rate_limit_retries && turn.simulate_rate_limit_retries > 0) {
      let attempts = 0;
      const failCount = turn.simulate_rate_limit_retries;
      return withRetry(
        async () => {
          attempts += 1;
          if (attempts <= failCount) {
            const err = new Error("429 RESOURCE_EXHAUSTED (recorded replay simulation)");
            err.status = 429;
            throw err;
          }
          return buildTurnResponse();
        },
        { maxRetries: 3, baseDelayMs: 1, logger: { warn: () => {}, error: () => {} } }
      );
    }

    return buildTurnResponse();
  }
}
