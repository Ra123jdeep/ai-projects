import Anthropic from "@anthropic-ai/sdk";
import { LlmProvider } from "./llmProvider.js";

/**
 * Real LLM provider backed by the official Anthropic SDK.
 * Only used when ANTHROPIC_API_KEY is set. Model comes from LLM_MODEL.
 */
export class AnthropicLlmProvider extends LlmProvider {
  constructor({
    apiKey = process.env.ANTHROPIC_API_KEY,
    model = process.env.LLM_MODEL || "claude-sonnet-4-20250514",
    client = null
  } = {}) {
    if (!client && (!apiKey || !apiKey.trim())) {
      throw new Error("ANTHROPIC_API_KEY is required for AnthropicLlmProvider");
    }
    super({ name: `anthropic:${model}`, isOffline: false });
    this.model = model;
    this.client = client || new Anthropic({ apiKey: apiKey.trim() });
  }

  async generate({ system, messages, tools }) {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: 1024,
      system,
      messages,
      tools
    });

    const textParts = [];
    const toolCalls = [];

    for (const block of response.content || []) {
      if (block.type === "text" && block.text) {
        textParts.push(block.text);
      } else if (block.type === "tool_use") {
        toolCalls.push({
          id: block.id,
          name: block.name,
          input: block.input || {}
        });
      }
    }

    return {
      stopReason: response.stop_reason === "tool_use" ? "tool_use" : "end_turn",
      text: textParts.join("\n").trim(),
      toolCalls
    };
  }
}
