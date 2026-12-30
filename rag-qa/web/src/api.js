const API_BASE = (import.meta.env.VITE_API_URL || "http://localhost:3001").replace(/\/+$/, "");

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function toFriendlyError(status, serverMessage, path) {
  if (status === 401) {
    if (path === "/auth/login") {
      return serverMessage || "Invalid username or password.";
    }
    return serverMessage || "Session expired. Please log in again.";
  }
  if (status === 429 || /busy|rate limit|quota|daily model call cap/i.test(serverMessage || "")) {
    return "The AI model is busy. Please try again in a moment.";
  }
  if (status === 400 && serverMessage) {
    return serverMessage;
  }
  if (status === 403 || status === 404) {
    return serverMessage || "You do not have permission for this action.";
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
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      ...options
    });
  } catch {
    throw new ApiError(0, "Cannot reach the assistant API. Please check that the server is running.");
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(response.status, toFriendlyError(response.status, data.error, path));
  }
  return data;
}

export function fetchHealth() {
  return requestJson("/health");
}

export function fetchMe() {
  return requestJson("/auth/me");
}

export function login(username, password) {
  return requestJson("/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password })
  });
}

export function logout() {
  return requestJson("/auth/logout", {
    method: "POST"
  });
}

export function sendChat({ message, history, record = false }) {
  return requestJson("/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(record ? { "X-Record": "1" } : {})
    },
    body: JSON.stringify({ message, history })
  });
}

export function confirmClaim(claimId) {
  return requestJson(`/claims/${encodeURIComponent(claimId)}/confirm`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function cancelClaim(claimId) {
  return requestJson(`/claims/${encodeURIComponent(claimId)}/cancel`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function submitFeedback(event_id, rating) {
  return requestJson("/feedback", {
    method: "POST",
    body: JSON.stringify({ event_id, rating })
  });
}

export function fetchAdminAnalytics() {
  return requestJson("/admin/analytics");
}

export function submitLeaveRequest(id) {
  return requestJson(`/leave/${encodeURIComponent(id)}/submit`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function cancelLeaveRequest(id) {
  return requestJson(`/leave/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
    body: JSON.stringify({})
  });
}
