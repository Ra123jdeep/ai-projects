import { sanitizeErrorForLog } from "../providers/retry.js";

const KEY_SHAPED_PATTERNS = [
  /AIza[0-9A-Za-z_-]{10,}/,
  /sk-ant-[0-9A-Za-z_-]{10,}/,
  /sk-[0-9A-Za-z_-]{16,}/,
  /ghp_[0-9A-Za-z]{10,}/,
  /Bearer\s+[0-9A-Za-z._-]{8,}/i,
  /hr_token=[^;\s]+/i
];

/**
 * Redacts API keys, Bearer tokens, cookies, and configured secrets from a string
 * using the existing sanitizeErrorForLog helper plus auth/token patterns.
 */
export function redactRecordingString(str) {
  let cleaned = sanitizeErrorForLog(str);
  const authSecret = process.env.AUTH_SECRET;
  if (authSecret && authSecret.trim() && authSecret.trim().length >= 8) {
    cleaned = cleaned.split(authSecret.trim()).join("[REDACTED]");
  }
  cleaned = cleaned
    .replace(/sk-[0-9A-Za-z_-]{16,}/g, "[REDACTED]")
    .replace(/ghp_[0-9A-Za-z]{10,}/g, "[REDACTED]")
    .replace(/hr_token=[^;\s]+/gi, "hr_token=[REDACTED]");
  return cleaned;
}

/**
 * Recursively redacts strings inside objects and arrays.
 */
export function redactRecordingValue(value) {
  if (typeof value === "string") {
    return redactRecordingString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactRecordingValue(item));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (
        k === "password" ||
        k === "password_hash" ||
        k === "cookie" ||
        k === "authorization" ||
        k === "token"
      ) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactRecordingValue(v);
      }
    }
    return out;
  }
  return value;
}

/**
 * Scans the entire recording object and throws if any key-shaped string remains.
 */
export function assertNoKeyLikeStrings(value, path = "recording") {
  if (typeof value === "string") {
    for (const pattern of KEY_SHAPED_PATTERNS) {
      if (pattern.test(value)) {
        throw new Error(`Recording export blocked: key-shaped string detected at ${path}`);
      }
    }
    for (const secretName of ["GEMINI_API_KEY", "ANTHROPIC_API_KEY", "AUTH_SECRET"]) {
      const secretVal = process.env[secretName];
      if (secretVal && secretVal.trim().length >= 8 && value.includes(secretVal.trim())) {
        throw new Error(`Recording export blocked: secret value detected at ${path}`);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoKeyLikeStrings(item, `${path}[${idx}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      assertNoKeyLikeStrings(v, `${path}.${k}`);
    }
  }
}

function countByStatus(items, statuses) {
  const counts = {};
  for (const s of statuses) counts[s] = 0;
  for (const item of items) {
    const s = item?.status || "unknown";
    counts[s] = (counts[s] || 0) + 1;
  }
  return counts;
}

/**
 * Builds a status-count snapshot of the claim, leave, and leave-request stores.
 * Contains counts only — no free text and no other employees' data.
 */
export function buildStoreSummary({ claimService, leaveService, leaveRequestService }) {
  const claims = claimService ? claimService.listClaims() : [];
  const leaveRequests = leaveRequestService ? leaveRequestService.listRequests() : [];
  const employees = leaveService ? leaveService.listEmployees() : [];

  return {
    claims: {
      total: claims.length,
      by_status: countByStatus(claims, ["draft", "submitted", "cancelled"])
    },
    leave_requests: {
      total: leaveRequests.length,
      by_status: countByStatus(leaveRequests, [
        "draft",
        "submitted",
        "approved",
        "rejected",
        "cancelled"
      ])
    },
    leave: {
      employee_count: employees.length
    }
  };
}

/**
 * Builds a redacted, verified recording object for a single /chat run.
 */
export function buildRecording({
  employee_id,
  message,
  history = [],
  model_turns = [],
  tool_results = [],
  store_summary
}) {
  const raw = {
    version: 1,
    recorded_from: "live_or_mock_chat",
    employee_id,
    message,
    history,
    model_turns,
    tool_results,
    store_summary
  };
  const redacted = redactRecordingValue(raw);
  assertNoKeyLikeStrings(redacted);
  return redacted;
}
