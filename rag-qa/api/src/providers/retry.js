export class ModelBusyError extends Error {
  constructor(message = "Model is busy, try again.") {
    super(message);
    this.statusCode = 503;
  }
}

export function isRateLimitOrQuotaError(err) {
  if (!err) return false;
  const status = err.status ?? err.statusCode ?? err.code;
  if (status === 429 || status === "RESOURCE_EXHAUSTED") return true;
  const msg = String(err.message || "");
  return /\b429\b|quota|rate.?limit|resource_exhausted|too many requests/i.test(msg);
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Retries a model call on 429 / quota errors with exponential backoff up to maxRetries times.
 * Never leaks raw SDK errors when exhausted; throws ModelBusyError instead.
 */
export async function withRetry(
  fn,
  { maxRetries = 3, baseDelayMs = 500, sleep = defaultSleep } = {}
) {
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (!isRateLimitOrQuotaError(err)) {
        throw err;
      }
      if (attempt === maxRetries) {
        throw new ModelBusyError("Model is busy, try again.");
      }
      const delayMs = baseDelayMs * 2 ** attempt;
      await sleep(delayMs);
    }
  }
  throw new ModelBusyError("Model is busy, try again.");
}
