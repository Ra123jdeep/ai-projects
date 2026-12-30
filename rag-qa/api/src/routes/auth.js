import { Router } from "express";
import { createIpRateLimiter } from "../middleware/rateLimit.js";
import { SESSION_COOKIE_NAME } from "../services/authService.js";

export function createAuthRouter({
  authService,
  requireAuth,
  loginRateLimitMaxPerMin = 10
}) {
  const router = Router();
  const loginLimiter = createIpRateLimiter({ maxRequests: loginRateLimitMaxPerMin });

  router.post("/auth/login", loginLimiter, (req, res) => {
    const { username, password } = req.body || {};
    const user = authService.authenticate(username, password);
    if (!user) {
      return res.status(401).json({ error: "Invalid username or password." });
    }

    const token = authService.signToken(user);
    res.cookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: authService.ttlSeconds * 1000
    });

    return res.json({ user });
  });

  router.post("/auth/logout", (req, res) => {
    res.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    return res.json({ ok: true });
  });

  router.get("/auth/me", requireAuth, (req, res) => {
    return res.json({ user: req.user });
  });

  return router;
}
