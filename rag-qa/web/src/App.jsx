import { useEffect, useRef, useState } from "react";
import {
  cancelClaim,
  confirmClaim,
  fetchEmployees,
  fetchHealth,
  sendChat
} from "./api.js";
import { ClaimCard } from "./components/ClaimCard.jsx";

export const MAX_MESSAGE_CHARS = 1000;
const THEME_STORAGE_KEY = "hr-assistant-theme";

const DEFAULT_EMPLOYEES = [
  { employee_id: "emp-001", name: "Asha Rao", department: "Engineering" },
  { employee_id: "emp-002", name: "Rohan Mehta", department: "Design" },
  { employee_id: "emp-003", name: "Priya Nair", department: "Operations" }
];

export const EXAMPLE_QUESTIONS = [
  "What is the home office allowance?",
  "How many days of paid annual leave do full-time employees receive?",
  "How much leave do I have?",
  "Draft an expense claim of 3500 rupees for a hotel stay",
  "Does the company cover dental braces?"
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

/**
 * Splits a snippet into plain-text segments, wrapping words that appear in the
 * user's question in <mark> elements. Never uses dangerouslySetInnerHTML.
 */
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
      <rect width="32" height="32" rx="8" fill="#2563eb" />
      <path d="M9 11h14M9 16h10M9 21h7" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

export default function App() {
  const [theme, setTheme] = useState(getInitialTheme);
  const [employees, setEmployees] = useState(DEFAULT_EMPLOYEES);
  const [employeeId, setEmployeeId] = useState("emp-001");
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [apiDown, setApiDown] = useState(false);
  const [ragUnavailable, setRagUnavailable] = useState(false);
  const [modeLabel, setModeLabel] = useState("Checking status...");
  const [claimsById, setClaimsById] = useState({});
  const [sidebarOpen, setSidebarOpen] = useState(false);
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
        if (health.offline) {
          setModeLabel("Offline keyword router");
        } else {
          setModeLabel(health.provider || "Live LLM");
        }
      })
      .catch(() => {
        if (!active) return;
        setApiDown(true);
        setModeLabel("API unreachable");
      });

    fetchEmployees()
      .then((data) => {
        if (!active || !Array.isArray(data.employees) || data.employees.length === 0) {
          return;
        }
        setEmployees(data.employees);
        setEmployeeId(data.employees[0].employee_id);
      })
      .catch(() => {
        // Keep default synthetic employees if API is not reachable.
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [messages, loading]);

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
        employee_id: employeeId,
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
      for (const call of result.tool_calls || []) {
        if (call.name === "draft_expense_claim" && call.output?.claim_id) {
          newClaims[call.output.claim_id] = call.output;
        }
      }
      if (Object.keys(newClaims).length > 0) {
        setClaimsById((prev) => ({ ...prev, ...newClaims }));
      }

      const assistantMsg = {
        id: `a-${Date.now()}`,
        role: "assistant",
        text: result.answer || "I don't know.",
        questionText: trimmed,
        sources: result.sources || [],
        toolCalls: result.tool_calls || [],
        trace: result.trace || [],
        timestamp: formatTime(new Date())
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setError(err.message || "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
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
    const data = await confirmClaim(claimId, employeeId);
    setClaimsById((prev) => ({ ...prev, [claimId]: data.claim }));
  }

  async function handleCancelClaim(claimId) {
    const data = await cancelClaim(claimId, employeeId);
    setClaimsById((prev) => ({ ...prev, [claimId]: data.claim }));
  }

  const charCount = input.length;
  const nearLimit = charCount >= 900;
  const overLimit = charCount > MAX_MESSAGE_CHARS;

  return (
    <div className="app-layout">
      <header className="app-header">
        <div className="header-left">
          <button
            type="button"
            className="btn-menu"
            aria-label="Toggle sidebar"
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen((prev) => !prev)}
          >
            Menu
          </button>
          <AppLogo />
          <h1>Northwind HR Policy Assistant</h1>
        </div>
        <div className="header-right">
          <div className="status-badge" data-testid="mode-badge">
            {modeLabel}
          </div>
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

      <div className="workspace">
        <aside className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`} aria-label="Sidebar">
          <div className="sidebar-section">
            <label className="field-label" htmlFor="employee-select">
              Employee
            </label>
            <select
              id="employee-select"
              aria-label="Employee"
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              disabled={loading}
            >
              {employees.map((emp) => (
                <option key={emp.employee_id} value={emp.employee_id}>
                  {emp.name} ({emp.employee_id})
                </option>
              ))}
            </select>
          </div>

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
    </div>
  );
}
