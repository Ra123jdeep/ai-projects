import { AnthropicLlmProvider } from "./anthropicProvider.js";
import { GeminiLlmProvider } from "./geminiProvider.js";
import { OfflineLlmProvider } from "./offlineProvider.js";

/**
 * Selects the LLM provider from LLM_PROVIDER (offline | anthropic | gemini).
 * If LLM_PROVIDER is unset, preserves default behaviour:
 * anthropic when ANTHROPIC_API_KEY is set, otherwise offline.
 */
export function createLlmProvider() {
  const requested = (process.env.LLM_PROVIDER || "").trim().toLowerCase();

  if (requested === "offline") {
    return new OfflineLlmProvider();
  }

  if (requested === "anthropic") {
    return new AnthropicLlmProvider({
      apiKey: process.env.ANTHROPIC_API_KEY,
      model: process.env.LLM_MODEL || "claude-sonnet-4-20250514"
    });
  }

  if (requested === "gemini") {
    return new GeminiLlmProvider({
      apiKey: process.env.GEMINI_API_KEY,
      model: process.env.LLM_MODEL || "gemini-2.5-flash"
    });
  }

  if (requested) {
    throw new Error(
      `Unsupported LLM_PROVIDER '${requested}'. Expected one of: offline, anthropic, gemini.`
    );
  }

  const anthropicKey = process.env.ANTHROPIC_API_KEY;
  if (anthropicKey && anthropicKey.trim()) {
    return new AnthropicLlmProvider({
      apiKey: anthropicKey.trim(),
      model: process.env.LLM_MODEL || "claude-sonnet-4-20250514"
    });
  }

  return new OfflineLlmProvider();
}
