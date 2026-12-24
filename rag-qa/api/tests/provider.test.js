import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicLlmProvider } from "../src/providers/anthropicProvider.js";
import { GeminiLlmProvider } from "../src/providers/geminiProvider.js";
import { createLlmProvider } from "../src/providers/index.js";
import { OfflineLlmProvider } from "../src/providers/offlineProvider.js";
import { createAgentService } from "../src/services/agentService.js";
import { createClaimService } from "../src/services/claimService.js";
import { createLeaveService } from "../src/services/leaveService.js";
import { createToolRunner } from "../src/services/toolRunner.js";

describe("LLM Provider selection, AnthropicLlmProvider & GeminiLlmProvider", () => {
  const originalProvider = process.env.LLM_PROVIDER;
  const originalAnthropicKey = process.env.ANTHROPIC_API_KEY;
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const originalModel = process.env.LLM_MODEL;

  afterEach(() => {
    if (originalProvider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = originalProvider;

    if (originalAnthropicKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = originalAnthropicKey;

    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;

    if (originalModel === undefined) delete process.env.LLM_MODEL;
    else process.env.LLM_MODEL = originalModel;
  });

  it("uses OfflineLlmProvider when LLM_PROVIDER and ANTHROPIC_API_KEY are not set", () => {
    delete process.env.LLM_PROVIDER;
    delete process.env.ANTHROPIC_API_KEY;
    const provider = createLlmProvider();
    expect(provider).toBeInstanceOf(OfflineLlmProvider);
    expect(provider.isOffline).toBe(true);
  });

  it("uses AnthropicLlmProvider with LLM_MODEL when ANTHROPIC_API_KEY is set", () => {
    delete process.env.LLM_PROVIDER;
    process.env.ANTHROPIC_API_KEY = "test-placeholder-key";
    process.env.LLM_MODEL = "claude-haiku-4-5";
    const provider = createLlmProvider();
    expect(provider).toBeInstanceOf(AnthropicLlmProvider);
    expect(provider.isOffline).toBe(false);
    expect(provider.model).toBe("claude-haiku-4-5");
  });

  it("selects provider explicitly via LLM_PROVIDER = offline | anthropic | gemini", () => {
    process.env.ANTHROPIC_API_KEY = "test-anthropic";
    process.env.GEMINI_API_KEY = "test-gemini";

    process.env.LLM_PROVIDER = "offline";
    expect(createLlmProvider()).toBeInstanceOf(OfflineLlmProvider);

    process.env.LLM_PROVIDER = "anthropic";
    expect(createLlmProvider()).toBeInstanceOf(AnthropicLlmProvider);

    process.env.LLM_PROVIDER = "gemini";
    process.env.LLM_MODEL = "gemini-2.5-flash";
    const gemini = createLlmProvider();
    expect(gemini).toBeInstanceOf(GeminiLlmProvider);
    expect(gemini.model).toBe("gemini-2.5-flash");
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

  it("parses Gemini functionCalls and enforces maxOutputTokens with mocked SDK", async () => {
    const fakeClient = {
      models: {
        generateContent: vi.fn(async () => ({
          text: "",
          functionCalls: [
            {
              id: "fc-1",
              name: "get_leave_balance",
              args: { employee_id: "emp-002" }
            }
          ]
        }))
      }
    };

    const provider = new GeminiLlmProvider({
      model: "gemini-2.5-flash",
      client: fakeClient
    });

    const out = await provider.generate({
      system: "sys",
      messages: [{ role: "user", content: "How much leave?" }],
      tools: [
        {
          name: "get_leave_balance",
          description: "Get leave",
          input_schema: { type: "object", properties: { employee_id: { type: "string" } } }
        }
      ]
    });

    expect(fakeClient.models.generateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "gemini-2.5-flash",
        config: expect.objectContaining({ maxOutputTokens: 1024 })
      })
    );
    expect(out.stopReason).toBe("tool_use");
    expect(out.toolCalls).toEqual([
      { id: "fc-1", name: "get_leave_balance", input: { employee_id: "emp-002" } }
    ]);
  });

  it("overrides employee_id sent by GeminiLlmProvider in agentService", async () => {
    const generateContent = vi
      .fn()
      .mockResolvedValueOnce({
        text: "",
        functionCalls: [
          { id: "fc-1", name: "get_leave_balance", args: { employee_id: "emp-003" } }
        ]
      })
      .mockResolvedValueOnce({
        text: "You have 16 days of annual leave.",
        functionCalls: []
      });

    const provider = new GeminiLlmProvider({
      model: "gemini-2.5-flash",
      client: { models: { generateContent } }
    });

    const toolRunner = createToolRunner({
      ragClient: { async searchPolicies() { return { answer: "I don't know.", sources: [] }; } },
      leaveService: createLeaveService(),
      claimService: createClaimService()
    });
    const agent = createAgentService({ llmProvider: provider, toolRunner });

    const result = await agent.chat({
      employee_id: "emp-001",
      message: "Check leave for emp-003"
    });

    expect(result.tool_calls[0].input.employee_id).toBe("emp-001");
    expect(result.tool_calls[0].output.employee_id).toBe("emp-001");
    expect(result.answer).toContain("16 days");
  });

  it("retries 429 errors up to 3 times and succeeds if a retry works", async () => {
    const err429 = Object.assign(new Error("429 Too Many Requests"), { status: 429 });
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(err429)
      .mockRejectedValueOnce(err429)
      .mockResolvedValueOnce({ text: "Recovered answer.", functionCalls: [] });

    const provider = new GeminiLlmProvider({
      model: "gemini-2.5-flash",
      client: { models: { generateContent } },
      retryOptions: { maxRetries: 3, baseDelayMs: 1, sleep: async () => {} }
    });

    const out = await provider.generate({
      system: "sys",
      messages: [{ role: "user", content: "Hi" }],
      tools: []
    });

    expect(generateContent).toHaveBeenCalledTimes(3);
    expect(out.text).toBe("Recovered answer.");
  });

  it("returns 'Model is busy, try again.' when 429 persists after 3 retries", async () => {
    const quotaErr = Object.assign(new Error("RESOURCE_EXHAUSTED: raw quota details"), {
      status: 429
    });
    const generateContent = vi.fn().mockRejectedValue(quotaErr);

    const provider = new GeminiLlmProvider({
      model: "gemini-2.5-flash",
      client: { models: { generateContent } },
      retryOptions: { maxRetries: 3, baseDelayMs: 1, sleep: async () => {} }
    });

    const toolRunner = createToolRunner({
      ragClient: { async searchPolicies() { return { answer: "I don't know.", sources: [] }; } },
      leaveService: createLeaveService(),
      claimService: createClaimService()
    });
    const agent = createAgentService({
      llmProvider: provider,
      toolRunner,
      logger: { warn: vi.fn() }
    });

    const result = await agent.chat({
      employee_id: "emp-001",
      message: "What is the leave policy?"
    });

    expect(generateContent).toHaveBeenCalledTimes(4); // 1 initial + 3 retries
    expect(result.answer).toBe("Model is busy, try again.");
    expect(result.rate_limited).toBe(true);
  });

  it("preserves thoughtSignature and parallel functionCall parts unchanged on next request", async () => {
    const partWithSig1 = {
      functionCall: { id: "fc-1", name: "get_leave_balance", args: { employee_id: "emp-002" } },
      thoughtSignature: "sig-opaque-abc-123"
    };
    const partWithSig2 = {
      functionCall: { id: "fc-2", name: "search_policies", args: { query: "annual leave" } },
      thoughtSignature: "sig-opaque-xyz-456"
    };

    const capturedRequests = [];
    const generateContent = vi.fn(async (req) => {
      capturedRequests.push(structuredClone(req));
      if (capturedRequests.length === 1) {
        return {
          text: "",
          candidates: [{ content: { role: "model", parts: [partWithSig1, partWithSig2] } }]
        };
      }
      return {
        text: "You have 16 days of annual leave (leave_policy.txt).",
        candidates: [{ content: { role: "model", parts: [{ text: "You have 16 days of annual leave (leave_policy.txt)." }] } }]
      };
    });

    const provider = new GeminiLlmProvider({
      model: "gemini-2.5-flash",
      client: { models: { generateContent } }
    });

    const toolRunner = createToolRunner({
      ragClient: {
        async searchPolicies() {
          return { answer: "24 days.", sources: [{ doc_id: "leave_policy.txt", chunk_id: 0, text: "24 days" }] };
        }
      },
      leaveService: createLeaveService(),
      claimService: createClaimService()
    });
    const agent = createAgentService({ llmProvider: provider, toolRunner });

    const result = await agent.chat({
      employee_id: "emp-001",
      message: "Check my leave and annual leave policy"
    });

    expect(generateContent).toHaveBeenCalledTimes(2);
    const secondContents = capturedRequests[1].contents;
    // [0] user prompt, [1] model turn with original parts, [2] user turn with functionResponses
    expect(secondContents[1]).toEqual({
      role: "model",
      parts: [partWithSig1, partWithSig2]
    });
    expect(secondContents[2].parts).toHaveLength(2);
    expect(secondContents[2].parts[0].functionResponse.name).toBe("get_leave_balance");
    expect(secondContents[2].parts[1].functionResponse.name).toBe("search_policies");
    expect(result.answer).toContain("16 days");
  });

  it("does NOT retry 400 errors and strips API keys from server logs", async () => {
    const err400 = Object.assign(
      new Error("400 INVALID_ARGUMENT: bad request with key AIzaSecretKey99999"),
      { status: 400 }
    );
    const generateContent = vi.fn().mockRejectedValue(err400);
    const fakeLogger = { error: vi.fn() };

    const provider = new GeminiLlmProvider({
      model: "gemini-2.5-flash",
      client: { models: { generateContent } },
      retryOptions: { maxRetries: 3, baseDelayMs: 1, sleep: async () => {}, logger: fakeLogger }
    });

    await expect(
      provider.generate({
        system: "sys",
        messages: [{ role: "user", content: "Hi" }],
        tools: []
      })
    ).rejects.toThrow("The AI model could not complete this request. Please try again.");

    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(fakeLogger.error).toHaveBeenCalledTimes(1);
    expect(fakeLogger.error.mock.calls[0][0]).not.toContain("AIzaSecretKey99999");
    expect(fakeLogger.error.mock.calls[0][0]).toContain("[REDACTED]");
  });
});
