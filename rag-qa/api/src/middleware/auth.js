import { parseCookies, SESSION_COOKIE_NAME } from "../services/authService.js";

export function createAuthMiddleware({ authService }) {
  function requireAuth(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (!token) {
      return res.status(401).json({ error: "Authentication required." });
    }

    const verified = authService.verifyToken(token);
    if (!verified.valid) {
      return res.status(401).json({
        error: verified.expired
          ? "Session expired. Please log in again."
          : "Invalid session. Please log in again."
      });
    }

    req.user = verified.user;
    return next();
  }

  function requireRole(role) {
    return (req, res, next) => {
      if (!req.user || req.user.role !== role) {
        return res.status(403).json({ error: "Forbidden." });
      }
      return next();
    };
  }

  return { requireAuth, requireRole };
}
