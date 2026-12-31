import { useEffect, useRef, useState } from "react";
import {
  cancelClaim,
  cancelLeaveRequest,
  confirmClaim,
  fetchHealth,
  fetchMe,
  login,
  logout,
  sendChat,
  submitFeedback,
  submitLeaveRequest
} from "./api.js";
import { AnalyticsPanel } from "./components/AnalyticsPanel.jsx";
import { ClaimCard } from "./components/ClaimCard.jsx";
import { GuardrailLab } from "./components/GuardrailLab.jsx";
import { LeaveRequestCard } from "./components/LeaveRequestCard.jsx";
import { OrgCard } from "./components/OrgCard.jsx";

export const MAX_MESSAGE_CHARS = 1000;
const THEME_STORAGE_KEY = "hr-assistant-theme";

export const EXAMPLE_QUESTIONS = [
  "What is the home office allowance?",
  "How many days of paid annual leave do full-time employees receive?",
  "How much leave do I have?",
  "Draft an expense claim of 3500 rupees for a hotel stay",
  "Does the company cover dental braces?",
  "Who is my manager?",
  "Who is on my team?"
];

const STOP_WORDS = new Set([
  "a", "an", "the", "of", "to", "in", "on", "for", "and", "or", "is", "are",
  "was", "were", "be", "by", "with", "at", "from", "as", "it", "this", "that",
  "what", "who", "when", "where", "how", "do", "does", "did", "can", "my", "i"
]);

function getInitialTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Ignore storage errors
  }
  if (window.matchMedia?.("(prefers-color-scheme: dark)")?.matches) {
    return "dark";
  }
  return "light";
}

function truncateSnippet(text, maxLength = 180) {
  if (!text) return "";
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength).trimEnd()}...`;
}

function formatTime(isoOrDate) {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function isIdkAnswer(answer) {
  return (answer || "").trim().toLowerCase() === "i don't know.";
}

function renderHighlightedSnippet(snippet, question) {
  const words = (question || "")
    .toLowerCase()
    .match(/[a-z0-9]+/g)
    ?.filter((w) => w.length >= 3 && !STOP_WORDS.has(w));

  if (!words || words.length === 0) {
    return snippet;
  }

  const wordSet = new Set(words);
  const parts = snippet.split(/(\b[a-zA-Z0-9]+\b)/g);

  return parts.map((part, idx) => {
    if (wordSet.has(part.toLowerCase())) {
      return (
        <mark key={idx} className="snippet-highlight">
          {part}
        </mark>
      );
    }
    return part;
  });
}

function ToolIcon({ tool }) {
  if (tool === "search_policies") {
    return (
      <svg className="timeline-svg" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="9" cy="9" r="5.5" stroke="currentColor" strokeWidth="1.8" />
        <path d="M13.5 13.5L17 17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (tool === "get_leave_balance") {
    return (
      <svg className="timeline-svg" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="3" y="4" width="14" height="13" rx="2" stroke="currentColor" strokeWidth="1.8" />
        <path d="M3 8h14M7 2v3M13 2v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className="timeline-svg" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M5 3h10v14l-2.5-1.5L10 17l-2.5-1.5L5 17V3z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M7.5 7.5h5M7.5 10.5h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function AppLogo() {
  return (
    <svg className="app-logo" viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#c2410c" />
      <path
        d="M16 6.5l2.8 6.7 6.7 2.8-6.7 2.8L16 25.5l-2.8-6.7-6.7-2.8 6.7-2.8L16 6.5z"
        fill="#faf7f2"
      />
      <circle cx="16" cy="16" r="2.2" fill="#c2410c" />
    </svg>
  );
}

export default function App() {
  const [theme, setTheme] = useState(getInitialTheme);
  const [user, setUser] = useState(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState("");

  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [apiDown, setApiDown] = useState(false);
  const [ragUnavailable, setRagUnavailable] = useState(false);
  const [modeLabel, setModeLabel] = useState("Checking status...");
  const [claimsById, setClaimsById] = useState({});
  const [leaveRequestsById, setLeaveRequestsById] = useState({});
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [activeTab, setActiveTab] = useState("chat");
  const [feedbackByEventId, setFeedbackByEventId] = useState({});
  const chatEndRef = useRef(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    let active = true;

    fetchHealth()
      .then((health) => {
        if (!active) return;
        setApiDown(false);
        setRagUnavailable(health.rag_service?.ok === false);
        setModeLabel(health.offline ? "Offline keyword router" : health.provider || "Live LLM");
      })
      .catch(() => {
        if (!active) return;
        setApiDown(true);
        setModeLabel("API unreachable");
      });

    fetchMe()
      .then((data) => {
        if (!active) return;
        setUser(data.user || null);
      })
      .catch((err) => {
        if (!active) return;
        setUser(null);
        if (err.status === 401 && /expired/i.test(err.message)) {
          setLoginError(err.message);
        }
      })
      .finally(() => {
        if (active) setAuthChecked(true);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [messages, loading]);

  async function handleLoginSubmit(event) {
    event.preventDefault();
    if (loginBusy) return;
    setLoginError("");
    setLoginBusy(true);
    try {
      const data = await login(loginUsername.trim(), loginPassword);
      setUser(data.user);
      setLoginPassword("");
      setMessages([]);
      setClaimsById({});
      setFeedbackByEventId({});
      setActiveTab("chat");
      setError("");
    } catch (err) {
      setLoginError(err.message || "Invalid username or password.");
    } finally {
      setLoginBusy(false);
    }
  }

  async function handleLogout() {
    try {
      await logout();
    } catch {
      // Clear client state even if request fails
    }
    setUser(null);
    setMessages([]);
    setClaimsById({});
    setFeedbackByEventId({});
    setActiveTab("chat");
    setError("");
    setLoginError("");
  }

  function handleSessionExpired(err) {
    if (err.status === 401) {
      setUser(null);
      setMessages([]);
      setClaimsById({});
      setFeedbackByEventId({});
      setActiveTab("chat");
      setLoginError(err.message || "Session expired. Please log in again.");
      return true;
    }
    return false;
  }

  async function submitMessage(textToSend) {
    const trimmed = textToSend.trim();
    if (!trimmed || loading) return;

    if (trimmed.length > MAX_MESSAGE_CHARS) {
      setError(`Message is too long (${trimmed.length}/${MAX_MESSAGE_CHARS} characters).`);
      return;
    }

    setError("");
    const history = messages.map((m) => ({ role: m.role, content: m.text }));
    const userMsg = {
      id: `u-${Date.now()}`,
      role: "user",
      text: trimmed,
      timestamp: formatTime(new Date())
    };

    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setSidebarOpen(false);
    setLoading(true);

    try {
      const result = await sendChat({
        message: trimmed,
        history
      });

      setApiDown(false);
      if (typeof result.offline === "boolean" && result.offline) {
        setModeLabel("Offline keyword router");
      }

      if (result.rate_limited) {
        setError("The AI model is busy. Please try again in a moment.");
      }

      const newClaims = {};
      const newLeaveReqs = {};
      for (const call of result.tool_calls || []) {
        if (call.name === "draft_expense_claim" && call.output?.claim_id) {
          newClaims[call.output.claim_id] = call.output;
        }
        if (call.name === "draft_leave_request" && call.output?.id) {
          newLeaveReqs[call.output.id] = call.output;
        }
      }
      if (Object.keys(newClaims).length > 0) {
        setClaimsById((prev) => ({ ...prev, ...newClaims }));
      }
      if (Object.keys(newLeaveReqs).length > 0) {
        setLeaveRequestsById((prev) => ({ ...prev, ...newLeaveReqs }));
      }

      const assistantMsg = {
        id: `a-${Date.now()}`,
        eventId: result.event_id || null,
        role: "assistant",
        text: result.answer || "I don't know.",
        questionText: trimmed,
        historyAtTurn: history,
        recording: result.recording || null,
        sources: result.sources || [],
        toolCalls: result.tool_calls || [],
        trace: result.trace || [],
        timestamp: formatTime(new Date())
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      if (!handleSessionExpired(err)) {
        setError(err.message || "Something went wrong. Please try again.");
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleDownloadTestCase(msg) {
    try {
      let recording = msg.recording;
      if (!recording) {
        const recorded = await sendChat({
          message: msg.questionText || "",
          history: msg.historyAtTurn || [],
          record: true
        });
        recording = recorded?.recording || null;
        if (recording) {
          setMessages((prev) =>
            prev.map((m) => (m.id === msg.id ? { ...m, recording } : m))
          );
        }
      }
      if (!recording) {
        setError("Could not record test case for this answer.");
        return;
      }
      const blob = new Blob([JSON.stringify(recording, null, 2)], {
        type: "application/json"
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `test-case-${msg.id}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      if (!handleSessionExpired(err)) {
        setError(err.message || "Could not download test case.");
      }
    }
  }

  function handleFormSubmit(event) {
    event.preventDefault();
    submitMessage(input);
  }

  function handleKeyDown(event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submitMessage(input);
    }
  }

  function handleNewChat() {
    setMessages([]);
    setClaimsById({});
    setError("");
    setSidebarOpen(false);
  }

  async function handleConfirmClaim(claimId) {
    try {
      const data = await confirmClaim(claimId);
      setClaimsById((prev) => ({ ...prev, [claimId]: data.claim }));
    } catch (err) {
      if (!handleSessionExpired(err)) {
        throw err;
      }
    }
  }

  async function handleCancelClaim(claimId) {
    try {
      const data = await cancelClaim(claimId);
      setClaimsById((prev) => ({ ...prev, [claimId]: data.claim }));
    } catch (err) {
      if (!handleSessionExpired(err)) {
        throw err;
      }
    }
  }

  async function handleSubmitLeave(reqId) {
    try {
      const data = await submitLeaveRequest(reqId);
      setLeaveRequestsById((prev) => ({ ...prev, [reqId]: data.leave_request }));
    } catch (err) {
      if (!handleSessionExpired(err)) {
        throw err;
      }
    }
  }

  async function handleCancelLeave(reqId) {
    try {
      const data = await cancelLeaveRequest(reqId);
      setLeaveRequestsById((prev) => ({ ...prev, [reqId]: data.leave_request }));
    } catch (err) {
      if (!handleSessionExpired(err)) {
        throw err;
      }
    }
  }

  async function handleFeedback(eventId, rating) {
    if (!eventId || feedbackByEventId[eventId]?.submitted) return;
    try {
      await submitFeedback(eventId, rating);
      setFeedbackByEventId((prev) => ({
        ...prev,
        [eventId]: { submitted: true, rating, error: "" }
      }));
    } catch (err) {
      if (!handleSessionExpired(err)) {
        setFeedbackByEventId((prev) => ({
          ...prev,
          [eventId]: { submitted: false, error: err.message || "Could not save feedback." }
        }));
      }
    }
  }

  const charCount = input.length;
  const nearLimit = charCount >= 900;
  const overLimit = charCount > MAX_MESSAGE_CHARS;

  return (
    <div className="app-layout">
      <header className="app-header">
        <div className="header-left">
          {user && (
            <button
              type="button"
              className="btn-menu"
              aria-label="Toggle sidebar"
              aria-expanded={sidebarOpen}
              onClick={() => setSidebarOpen((prev) => !prev)}
            >
              Menu
            </button>
          )}
          <AppLogo />
          <h1>Northwind HR Policy Assistant</h1>
        </div>
        <div className="header-right">
          {user && (
            <nav className="nav-tabs" aria-label="Views">
              <button
                type="button"
                className={`tab-btn ${activeTab === "chat" ? "tab-active" : ""}`}
                onClick={() => setActiveTab("chat")}
              >
                Chat
              </button>
              <button
                type="button"
                className={`tab-btn ${activeTab === "guardrail" ? "tab-active" : ""}`}
                onClick={() => setActiveTab("guardrail")}
              >
                Guardrail Lab
              </button>
              {user.role === "hr_admin" && (
                <button
                  type="button"
                  className={`tab-btn ${activeTab === "analytics" ? "tab-active" : ""}`}
                  onClick={() => setActiveTab("analytics")}
                >
                  Analytics
                </button>
              )}
            </nav>
          )}
          <div className="status-badge" data-testid="mode-badge">
            {modeLabel}
          </div>
          {user && (
            <div className="user-pill" data-testid="user-badge">
              <span>{user.name}</span>
              <span className="role-tag">{user.role}</span>
            </div>
          )}
          {user && (
            <button type="button" className="btn-theme" onClick={handleLogout}>
              Logout
            </button>
          )}
          <button
            type="button"
            className="btn-theme"
            aria-label="Toggle color theme"
            onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
          >
            {theme === "dark" ? "Light mode" : "Dark mode"}
          </button>
        </div>
      </header>

      {!authChecked ? (
        <main className="login-page">
          <div className="login-card">Loading session...</div>
        </main>
      ) : !user ? (
        <main className="login-page">
          <form className="login-card" onSubmit={handleLoginSubmit} aria-label="Sign in">
            <h2>Sign in</h2>
            <p className="login-subtitle">
              Demo login for Northwind HR Policy Assistant (see README for demo accounts).
            </p>

            {apiDown && (
              <div className="banner banner-error" role="alert">
                Cannot reach the assistant API. Please check that the server is running.
              </div>
            )}

            {loginError && (
              <div className="banner banner-error" role="alert">
                {loginError}
              </div>
            )}

            <div className="login-field">
              <label className="field-label" htmlFor="login-username">
                Username
              </label>
              <input
                id="login-username"
                type="text"
                autoComplete="username"
                value={loginUsername}
                onChange={(e) => setLoginUsername(e.target.value)}
                disabled={loginBusy}
                required
              />
            </div>

            <div className="login-field">
              <label className="field-label" htmlFor="login-password">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                disabled={loginBusy}
                required
              />
            </div>

            <button
              type="submit"
              className="btn-primary btn-full"
              disabled={loginBusy || !loginUsername.trim() || !loginPassword}
            >
              {loginBusy ? "Signing in..." : "Sign in"}
            </button>
          </form>
        </main>
      ) : user.role === "hr_admin" && activeTab === "analytics" ? (
        <main className="analytics-wrapper">
          <AnalyticsPanel onSessionExpired={handleSessionExpired} />
        </main>
      ) : activeTab === "guardrail" ? (
        <main className="analytics-wrapper">
          <GuardrailLab user={user} onSessionExpired={handleSessionExpired} />
        </main>
      ) : (
        <div className="workspace">
          <aside className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`} aria-label="Sidebar">
            <button
              type="button"
              className="btn-secondary btn-full"
              onClick={handleNewChat}
              disabled={loading}
            >
              New chat
            </button>

            <div className="sidebar-section">
              <div className="field-label">Example questions</div>
              <ul className="example-list">
                {EXAMPLE_QUESTIONS.map((question) => (
                  <li key={question}>
                    <button
                      type="button"
                      className="example-btn"
                      disabled={loading}
                      onClick={() => submitMessage(question)}
                    >
                      {question}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </aside>

          <div className="main-area">
            {apiDown && (
              <div className="banner banner-error" role="alert">
                Cannot reach the assistant API. Please check that the server is running.
              </div>
            )}

            {ragUnavailable && !apiDown && (
              <div className="banner banner-warning" role="status">
                Policy search (RAG service) is currently unavailable.
              </div>
            )}

            {error && (
              <div className="banner banner-error" role="alert">
                {error}
              </div>
            )}

            <main className="chat-window" aria-label="Chat messages">
              {messages.length === 0 && (
                <div className="empty-state">
                  <h2>Welcome to the HR Policy Assistant</h2>
                  <p>
                    Ask a policy question, check your leave balance, or draft an expense claim.
                    Click an example below to start:
                  </p>
                  <div className="empty-examples">
                    {EXAMPLE_QUESTIONS.map((question) => (
                      <button
                        key={`empty-${question}`}
                        type="button"
                        className="example-chip"
                        disabled={loading}
                        onClick={() => submitMessage(question)}
                      >
                        {question}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((msg) => {
                const idk = msg.role === "assistant" && isIdkAnswer(msg.text);
                const maxScore =
                  msg.sources?.length > 0
                    ? Math.max(...msg.sources.map((s) => Number(s.score) || 0), 0)
                    : 0;

                return (
                  <article key={msg.id} className={`message message-${msg.role} message-fade-in`}>
                    <div className="message-header">
                      <span className="message-role">
                        {msg.role === "user" ? "You" : "Assistant"}
                      </span>
                      <span className="message-time">{msg.timestamp}</span>
                    </div>

                    {/* Plain text rendering only — never use dangerouslySetInnerHTML */}
                    <div className="message-text">{msg.text}</div>

                    {msg.role === "assistant" && msg.toolCalls?.length > 0 && (
                      <div className="meta-row">
                        <span className="meta-label">Tools used:</span>
                        <ul className="tool-list">
                          {msg.toolCalls.map((call, idx) => (
                            <li key={`${msg.id}-tool-${idx}`} className="tool-pill">
                              {call.name}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {msg.role === "assistant" && idk && (
                      <div className="meta-note">No matching policy found</div>
                    )}

                    {msg.role === "assistant" && !idk && msg.sources?.length > 0 && (
                      <details className="collapsible-details">
                        <summary>Sources ({msg.sources.length})</summary>
                        <div className="source-cards">
                          {msg.sources.map((src, idx) => {
                            const scoreVal = Number(src.score) || 0;
                            const pct = maxScore > 0 ? Math.round((scoreVal / maxScore) * 100) : 0;
                            const snippet = truncateSnippet(src.text);
                            return (
                              <div key={`${msg.id}-src-${idx}`} className="source-card">
                                <div className="source-card-header">
                                  <strong className="source-doc">{src.doc_id}</strong>
                                  <div className="score-bar-group">
                                    <span className="score-label">similarity score</span>
                                    <div
                                      className="score-track"
                                      role="progressbar"
                                      aria-label="similarity score"
                                      aria-valuenow={pct}
                                      aria-valuemin={0}
                                      aria-valuemax={100}
                                    >
                                      <div className="score-fill" style={{ width: `${pct}%` }} />
                                    </div>
                                  </div>
                                </div>
                                <p className="source-snippet">
                                  {renderHighlightedSnippet(snippet, msg.questionText)}
                                </p>
                              </div>
                            );
                          })}
                        </div>
                      </details>
                    )}

                    {msg.role === "assistant" && msg.trace?.length > 0 && (
                      <details className="collapsible-details trace-details">
                        <summary>Agent trace ({msg.trace.length})</summary>
                        <div className="timeline">
                          {msg.trace.map((item, idx) => (
                            <div key={`${msg.id}-trace-${idx}`} className="timeline-node">
                              <div className="timeline-icon">
                                <ToolIcon tool={item.tool} />
                              </div>
                              <div className="timeline-body">
                                <div className="timeline-title">
                                  <strong>Step {item.step}</strong>: {item.tool}{" "}
                                  <span className="timeline-duration">({item.duration_ms} ms)</span>
                                </div>
                                {item.employee_id_override &&
                                  item.employee_id_override.model_asked !==
                                    item.employee_id_override.server_used && (
                                    <div className="override-badge">
                                      server overrode employee_id: model asked{" "}
                                      {item.employee_id_override.model_asked}, server used{" "}
                                      {item.employee_id_override.server_used}
                                    </div>
                                  )}
                                <div className="trace-meta">Args: {JSON.stringify(item.args)}</div>
                                <div className="trace-meta">Result: {item.summary}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}

                    {msg.role === "assistant" &&
                      (msg.toolCalls || [])
                        .filter((call) => call.name === "get_org_info" && call.output && !call.output.error)
                        .map((call, idx) => (
                          <OrgCard key={`${msg.id}-org-${idx}`} data={call.output} />
                        ))}

                    {msg.role === "assistant" &&
                      (msg.toolCalls || [])
                        .filter((call) => call.name === "draft_leave_request" && call.output?.id)
                        .map((call) => {
                          const stored = leaveRequestsById[call.output.id] || call.output;
                          return (
                            <LeaveRequestCard
                              key={stored.id}
                              request={stored}
                              onSubmit={handleSubmitLeave}
                              onCancel={handleCancelLeave}
                            />
                          );
                        })}

                    {msg.role === "assistant" &&
                      (msg.toolCalls || [])
                        .filter((call) => call.name === "draft_expense_claim" && call.output?.claim_id)
                        .map((call) => {
                          const stored = claimsById[call.output.claim_id] || call.output;
                          return (
                            <ClaimCard
                              key={stored.claim_id}
                              claim={stored}
                              onConfirm={handleConfirmClaim}
                              onCancel={handleCancelClaim}
                            />
                          );
                        })}

                    {msg.role === "assistant" && msg.eventId && (
                      <div className="feedback-row">
                        <button
                          type="button"
                          className="btn-feedback"
                          aria-label="Thumbs up"
                          disabled={Boolean(feedbackByEventId[msg.eventId]?.submitted)}
                          onClick={() => handleFeedback(msg.eventId, 1)}
                        >
                          👍
                        </button>
                        <button
                          type="button"
                          className="btn-feedback"
                          aria-label="Thumbs down"
                          disabled={Boolean(feedbackByEventId[msg.eventId]?.submitted)}
                          onClick={() => handleFeedback(msg.eventId, -1)}
                        >
                          👎
                        </button>
                        {feedbackByEventId[msg.eventId]?.submitted && (
                          <span className="feedback-thanks">Thanks</span>
                        )}
                        {feedbackByEventId[msg.eventId]?.error && (
                          <span className="inline-error" role="alert">
                            {feedbackByEventId[msg.eventId].error}
                          </span>
                        )}
                      </div>
                    )}

                    {msg.role === "assistant" && (
                      <div className="download-case-row">
                        <button
                          type="button"
                          className="btn-download-case"
                          onClick={() => handleDownloadTestCase(msg)}
                        >
                          Download test case
                        </button>
                        <span className="download-note">
                          Contains your message text. Review before sharing.
                        </span>
                      </div>
                    )}
                  </article>
                );
              })}

              {loading && (
                <div className="skeleton-card" role="status" aria-label="Thinking">
                  <div className="skeleton-line skeleton-short" />
                  <div className="skeleton-line" />
                  <div className="skeleton-line skeleton-medium" />
                  <span className="sr-only">Thinking...</span>
                </div>
              )}

              <div ref={chatEndRef} />
            </main>

            <form className="chat-form" onSubmit={handleFormSubmit}>
              <div className="input-wrapper">
                <label className="sr-only" htmlFor="chat-input">
                  Message
                </label>
                <textarea
                  id="chat-input"
                  aria-label="Message"
                  rows={2}
                  placeholder="Ask an HR policy question... (Enter to send, Shift+Enter for new line)"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  disabled={loading}
                />
                <div
                  className={`char-counter ${overLimit ? "char-over" : nearLimit ? "char-near" : ""}`}
                  data-testid="char-counter"
                >
                  {charCount} / {MAX_MESSAGE_CHARS}
                </div>
              </div>
              <button
                type="submit"
                className="btn-primary"
                disabled={loading || !input.trim() || overLimit}
              >
                {loading ? "Sending..." : "Send"}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
