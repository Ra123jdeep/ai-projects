const API_BASE = (import.meta.env.VITE_API_URL || "http://localhost:3001").replace(/\/+$/, "");

function toFriendlyError(status, serverMessage) {
  if (status === 429 || /busy|rate limit|quota|daily model call cap/i.test(serverMessage || "")) {
    return "The AI model is busy. Please try again in a moment.";
  }
  if (status === 400 && serverMessage) {
    return serverMessage;
  }
  if (status === 403 || status === 404) {
    return serverMessage || "That claim could not be updated.";
  }
  if (status >= 500) {
    return "The assistant could not complete your request. Please try again.";
  }
  return "Something went wrong. Please try again.";
}

async function requestJson(path, options = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      headers: { "Content-Type": "application/json" },
      ...options
    });
  } catch {
    throw new Error("Cannot reach the assistant API. Please check that the server is running.");
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(toFriendlyError(response.status, data.error));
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
