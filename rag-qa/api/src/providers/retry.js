export class ModelBusyError extends Error {
  constructor(message = "Model is busy, try again.") {
    super(message);
    this.statusCode = 503;
  }
}

export class ProviderError extends Error {
  constructor(
    message = "The AI model could not complete this request. Please try again.",
    statusCode = 502
  ) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function isRateLimitOrQuotaError(err) {
  if (!err) return false;
  const status = err.status ?? err.statusCode ?? err.code;
  if (status === 429 || status === "RESOURCE_EXHAUSTED") return true;
  const msg = String(err.message || "");
  return /\b429\b|quota|rate.?limit|resource_exhausted|too many requests/i.test(msg);
}

export function is5xxError(err) {
  if (!err) return false;
  const status = Number(err.status ?? err.statusCode);
  return Number.isFinite(status) && status >= 500 && status < 600;
}

/**
 * Removes any API keys or Bearer tokens before logging provider errors on the server.
 */
export function sanitizeErrorForLog(err) {
  const raw = err?.stack || err?.message || String(err);
  let cleaned = raw;
  for (const envKey of [process.env.GEMINI_API_KEY, process.env.ANTHROPIC_API_KEY]) {
    if (envKey && envKey.trim()) {
      cleaned = cleaned.split(envKey.trim()).join("[REDACTED]");
    }
  }
  cleaned = cleaned
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED]")
    .replace(/sk-ant-[0-9A-Za-z_-]{10,}/g, "[REDACTED]")
    .replace(/Bearer\s+[0-9A-Za-z._-]+/gi, "Bearer [REDACTED]");
  return cleaned;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Retries ONLY 429/quota and 5xx errors with exponential backoff up to maxRetries times.
 * 400 and auth errors (401/403/404) are NOT retried.
 * Logs the sanitized error on the server and never exposes raw provider errors.
 */
export async function withRetry(
  fn,
  { maxRetries = 3, baseDelayMs = 500, sleep = defaultSleep, logger = console } = {}
) {
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      const rateLimited = isRateLimitOrQuotaError(err);
      const serverErr = is5xxError(err);
      const retryable = rateLimited || serverErr;

      if (!retryable || attempt === maxRetries) {
        logger.error(`[llm-provider] Provider error: ${sanitizeErrorForLog(err)}`);
        if (rateLimited) {
          throw new ModelBusyError("Model is busy, try again.");
        }
        throw new ProviderError(
          "The AI model could not complete this request. Please try again."
        );
      }

      const delayMs = baseDelayMs * 2 ** attempt;
      await sleep(delayMs);
    }
  }
  throw new ProviderError("The AI model could not complete this request. Please try again.");
}
