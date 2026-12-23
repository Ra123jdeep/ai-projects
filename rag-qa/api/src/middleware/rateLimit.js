/**
 * Simple in-memory per-IP rate limiter for Express routes.
 */
export function createIpRateLimiter({
  windowMs = 60_000,
  maxRequests = Number(process.env.RATE_LIMIT_MAX_PER_MIN) || 60
} = {}) {
  const hits = new Map();

  return function ipRateLimiter(req, res, next) {
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    const record = hits.get(ip);

    if (!record || now - record.windowStart >= windowMs) {
      hits.set(ip, { count: 1, windowStart: now });
      return next();
    }

    if (record.count >= maxRequests) {
      return res.status(429).json({
        error: `Rate limit exceeded (max ${maxRequests} requests per minute). Please try again later.`
      });
    }

    record.count += 1;
    return next();
  };
}
