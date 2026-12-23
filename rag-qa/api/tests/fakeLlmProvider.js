import { LlmProvider } from "../src/providers/llmProvider.js";

/**
 * Scripted fake LLM provider for unit tests.
 * Pops the next response from a queue on each generate() call.
 */
export class FakeLlmProvider extends LlmProvider {
  constructor(responses = []) {
    super({ name: "fake-llm", isOffline: false });
    this.responses = [...responses];
    this.calls = [];
  }

  async generate(params) {
    this.calls.push(params);
    if (this.responses.length === 0) {
      return { stopReason: "end_turn", text: "I don't know.", toolCalls: [] };
    }
    return this.responses.shift();
  }
}
