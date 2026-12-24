import { GoogleGenAI } from "@google/genai";
import { LlmProvider } from "./llmProvider.js";
import { withRetry } from "./retry.js";

export const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";
export const DEFAULT_MAX_OUTPUT_TOKENS = 1024;

function safeJsonParse(str) {
  try {
    return JSON.parse(str);
  } catch {
    return { raw: str };
  }
}

/**
 * Converts our shared message list into @google/genai contents.
 * When an assistant turn has rawContent (from response.candidates[0].content),
 * its original parts (including thoughtSignature) are preserved verbatim.
 */
function toGeminiContents(messages) {
  const toolNameById = new Map();
  const contents = [];

  for (const msg of messages) {
    if (typeof msg.content === "string") {
      contents.push({
        role: msg.role === "assistant" ? "model" : "user",
        parts: [{ text: msg.content }]
      });
      continue;
    }

    if (!Array.isArray(msg.content)) continue;

    if (msg.role === "assistant") {
      for (const b of msg.content) {
        if (b.type === "tool_use" && b.id) {
          toolNameById.set(b.id, b.name);
        }
      }

      if (msg.rawContent && Array.isArray(msg.rawContent.parts)) {
        // Keep the model's exact original parts (including thoughtSignature) unchanged.
        contents.push({
          role: msg.rawContent.role || "model",
          parts: msg.rawContent.parts
        });
      } else {
        const parts = msg.content
          .filter((b) => b.type === "tool_use")
          .map((b) => ({
            functionCall: {
              name: b.name,
              args: b.input || {}
            }
          }));
        if (parts.length > 0) {
          contents.push({ role: "model", parts });
        }
      }
    } else {
      const parts = msg.content
        .filter((b) => b.type === "tool_result")
        .map((b) => ({
          functionResponse: {
            name: toolNameById.get(b.tool_use_id) || "tool",
            id: b.tool_use_id,
            response: { output: safeJsonParse(b.content) }
          }
        }));
      if (parts.length > 0) {
        contents.push({ role: "user", parts });
      }
    }
  }

  return contents;
}

/**
 * Real LLM provider backed by the official Google Gen AI SDK (@google/genai).
 * Uses GEMINI_API_KEY and LLM_MODEL. Retries 429 and 5xx errors up to 3 times.
 */
export class GeminiLlmProvider extends LlmProvider {
  constructor({
    apiKey = process.env.GEMINI_API_KEY,
    model = process.env.LLM_MODEL || DEFAULT_GEMINI_MODEL,
    maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS,
    client = null,
    retryOptions = {}
  } = {}) {
    if (!client && (!apiKey || !apiKey.trim())) {
      throw new Error("GEMINI_API_KEY is required for GeminiLlmProvider");
    }
    super({ name: `gemini:${model}`, isOffline: false });
    this.model = model;
    this.maxOutputTokens = maxOutputTokens;
    this.client = client || new GoogleGenAI({ apiKey: apiKey.trim() });
    this.retryOptions = retryOptions;
  }

  async generate({ system, messages, tools = [] }) {
    const functionDeclarations = tools.map((t) => ({
      name: t.name,
      description: t.description,
      parametersJsonSchema: t.input_schema
    }));

    const config = {
      systemInstruction: system,
      maxOutputTokens: this.maxOutputTokens
    };
    if (functionDeclarations.length > 0) {
      config.tools = [{ functionDeclarations }];
    }

    const response = await withRetry(
      () =>
        this.client.models.generateContent({
          model: this.model,
          contents: toGeminiContents(messages),
          config
        }),
      this.retryOptions
    );

    const rawAssistantContent = response?.candidates?.[0]?.content || null;

    let functionCalls = Array.isArray(response?.functionCalls) ? response.functionCalls : [];
    if (functionCalls.length === 0 && Array.isArray(rawAssistantContent?.parts)) {
      functionCalls = rawAssistantContent.parts
        .filter((p) => p.functionCall)
        .map((p) => p.functionCall);
    }

    const toolCalls = functionCalls.map((fc, idx) => ({
      id: fc.id || `gemini-call-${idx + 1}`,
      name: fc.name,
      input: fc.args || {}
    }));

    if (toolCalls.length > 0) {
      return {
        stopReason: "tool_use",
        text: (response?.text || "").trim(),
        toolCalls,
        rawAssistantContent
      };
    }

    return {
      stopReason: "end_turn",
      text: (response?.text || "").trim(),
      toolCalls: [],
      rawAssistantContent
    };
  }
}
