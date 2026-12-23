const API_BASE = (import.meta.env.VITE_API_URL || "http://localhost:3001").replace(/\/+$/, "");

async function requestJson(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed with HTTP ${response.status}`);
  }
  return data;
}

export function fetchHealth() {
  return requestJson("/health");
}

export function fetchEmployees() {
  return requestJson("/employees");
}

export function sendChat({ employee_id, message, history }) {
  return requestJson("/chat", {
    method: "POST",
    body: JSON.stringify({ employee_id, message, history })
  });
}

export function confirmClaim(claimId, employee_id) {
  return requestJson(`/claims/${encodeURIComponent(claimId)}/confirm`, {
    method: "POST",
    body: JSON.stringify({ employee_id })
  });
}

export function cancelClaim(claimId, employee_id) {
  return requestJson(`/claims/${encodeURIComponent(claimId)}/cancel`, {
    method: "POST",
    body: JSON.stringify({ employee_id })
  });
}
