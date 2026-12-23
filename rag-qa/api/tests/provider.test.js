import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicLlmProvider } from "../src/providers/anthropicProvider.js";
import { createLlmProvider } from "../src/providers/index.js";
import { OfflineLlmProvider } from "../src/providers/offlineProvider.js";

describe("LLM Provider selection & AnthropicLlmProvider", () => {
  const originalKey = process.env.ANTHROPIC_API_KEY;
  const originalModel = process.env.LLM_MODEL;

  afterEach(() => {
    if (originalKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = originalKey;

    if (originalModel === undefined) delete process.env.LLM_MODEL;
    else process.env.LLM_MODEL = originalModel;
  });

  it("uses OfflineLlmProvider when ANTHROPIC_API_KEY is not set", () => {
    delete process.env.ANTHROPIC_API_KEY;
    const provider = createLlmProvider();
    expect(provider).toBeInstanceOf(OfflineLlmProvider);
    expect(provider.isOffline).toBe(true);
  });

  it("uses AnthropicLlmProvider with LLM_MODEL when ANTHROPIC_API_KEY is set", () => {
    process.env.ANTHROPIC_API_KEY = "test-placeholder-key";
    process.env.LLM_MODEL = "claude-haiku-4-5";
    const provider = createLlmProvider();
    expect(provider).toBeInstanceOf(AnthropicLlmProvider);
    expect(provider.isOffline).toBe(false);
    expect(provider.model).toBe("claude-haiku-4-5");
  });

  it("parses text and tool_use blocks from Anthropic SDK response", async () => {
    const fakeClient = {
      messages: {
        create: vi.fn(async () => ({
          stop_reason: "tool_use",
          content: [
            { type: "text", text: "Let me check that." },
            {
              type: "tool_use",
              id: "toolu_123",
              name: "search_policies",
              input: { query: "annual leave" }
            }
          ]
        }))
      }
    };

    const provider = new AnthropicLlmProvider({
      model: "claude-sonnet-4-20250514",
      client: fakeClient
    });

    const out = await provider.generate({
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      tools: []
    });

    expect(fakeClient.messages.create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "claude-sonnet-4-20250514",
        max_tokens: 1024
      })
    );
    expect(out.stopReason).toBe("tool_use");
    expect(out.text).toBe("Let me check that.");
    expect(out.toolCalls).toEqual([
      { id: "toolu_123", name: "search_policies", input: { query: "annual leave" } }
    ]);
  });
});
