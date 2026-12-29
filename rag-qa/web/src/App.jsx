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

function truncateSnippet(text, maxLength = 160) {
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

export default function App() {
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
          <div>
            <h1>Northwind HR Policy Assistant</h1>
          </div>
        </div>
        <div className="status-badge" data-testid="mode-badge">
          {modeLabel}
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
              return (
                <article key={msg.id} className={`message message-${msg.role}`}>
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
                    <details className="sources-details">
                      <summary>Sources ({msg.sources.length})</summary>
                      <ul className="source-list">
                        {msg.sources.map((src, idx) => (
                          <li key={`${msg.id}-src-${idx}`} className="source-item">
                            <strong>{src.doc_id}</strong>: {truncateSnippet(src.text)}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}

                  {msg.role === "assistant" && msg.trace?.length > 0 && (
                    <details className="trace-details">
                      <summary>Agent trace ({msg.trace.length})</summary>
                      <ol className="trace-list">
                        {msg.trace.map((item, idx) => (
                          <li key={`${msg.id}-trace-${idx}`} className="trace-item">
                            <div>
                              <strong>Step {item.step}</strong>: {item.tool} ({item.duration_ms} ms)
                            </div>
                            <div className="trace-meta">Args: {JSON.stringify(item.args)}</div>
                            {item.employee_id_override &&
                              item.employee_id_override.model_asked !==
                                item.employee_id_override.server_used && (
                                <div className="trace-override">
                                  model asked: {item.employee_id_override.model_asked}, server used:{" "}
                                  {item.employee_id_override.server_used}
                                </div>
                              )}
                            <div className="trace-meta">Result: {item.summary}</div>
                          </li>
                        ))}
                      </ol>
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
              <div className="loading-indicator" role="status">
                Thinking...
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
