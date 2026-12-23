import { AnthropicLlmProvider } from "./anthropicProvider.js";
import { OfflineLlmProvider } from "./offlineProvider.js";

/**
 * Selects the real Anthropic provider when ANTHROPIC_API_KEY is set,
 * otherwise falls back to the offline keyword router.
 */
export function createLlmProvider() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (apiKey && apiKey.trim()) {
    return new AnthropicLlmProvider({
      apiKey: apiKey.trim(),
      model: process.env.LLM_MODEL || "claude-sonnet-4-20250514"
    });
  }
  return new OfflineLlmProvider();
}
