import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_USERS_PATH = path.resolve(__dirname, "../../data/users.json");

export const SESSION_COOKIE_NAME = "hr_session";
export const DEFAULT_SESSION_TTL_SECONDS = 900; // 15 minutes

function base64UrlEncode(input) {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(str) {
  return Buffer.from(str, "base64url").toString("utf-8");
}

export function verifyScryptPassword(password, storedHash) {
  if (typeof password !== "string" || typeof storedHash !== "string") return false;
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, "hex");
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== "string") return cookies;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

/**
 * Demo auth service using Node's built-in crypto (scrypt + HS256 JWT).
 */
export function createAuthService({
  usersPath = DEFAULT_USERS_PATH,
  authSecret,
  ttlSeconds = DEFAULT_SESSION_TTL_SECONDS
}) {
  if (!authSecret || typeof authSecret !== "string" || !authSecret.trim()) {
    throw new Error("AUTH_SECRET is required");
  }
  const secret = authSecret.trim();

  function loadUsers() {
    const raw = fs.readFileSync(usersPath, "utf-8");
    return JSON.parse(raw);
  }

  return {
    ttlSeconds,

    authenticate(username, password) {
      if (typeof username !== "string" || typeof password !== "string") return null;
      const cleanUser = username.trim().toLowerCase();
      if (!cleanUser || !password) return null;

      const users = loadUsers();
      const user = users.find((u) => u.username.toLowerCase() === cleanUser);
      if (!user || !verifyScryptPassword(password, user.password_hash)) {
        return null;
      }

      return {
        username: user.username,
        employee_id: user.employee_id,
        name: user.name,
        role: user.role
      };
    },

    signToken(user, customTtlSeconds = ttlSeconds) {
      const now = Math.floor(Date.now() / 1000);
      const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
      const payload = base64UrlEncode(
        JSON.stringify({
          sub: user.username,
          employee_id: user.employee_id,
          name: user.name,
          role: user.role,
          iat: now,
          exp: now + customTtlSeconds
        })
      );
      const signingInput = `${header}.${payload}`;
      const sig = crypto.createHmac("sha256", secret).update(signingInput).digest("base64url");
      return `${signingInput}.${sig}`;
    },

    verifyToken(token) {
      if (!token || typeof token !== "string") {
        return { valid: false, expired: false };
      }
      const parts = token.split(".");
      if (parts.length !== 3) {
        return { valid: false, expired: false };
      }
      const [header, payload, sig] = parts;
      const signingInput = `${header}.${payload}`;
      const expectedSig = crypto
        .createHmac("sha256", secret)
        .update(signingInput)
        .digest("base64url");

      const sigBuf = Buffer.from(sig);
      const expectedBuf = Buffer.from(expectedSig);
      if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
        return { valid: false, expired: false };
      }

      try {
        const claims = JSON.parse(base64UrlDecode(payload));
        const now = Math.floor(Date.now() / 1000);
        if (typeof claims.exp !== "number" || claims.exp <= now) {
          return { valid: false, expired: true };
        }
        return {
          valid: true,
          expired: false,
          user: {
            username: claims.sub,
            employee_id: claims.employee_id,
            name: claims.name,
            role: claims.role
          }
        };
      } catch {
        return { valid: false, expired: false };
      }
    }
  };
}
