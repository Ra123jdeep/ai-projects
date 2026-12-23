import { useEffect, useState } from "react";
import {
  cancelClaim,
  confirmClaim,
  fetchEmployees,
  fetchHealth,
  sendChat
} from "./api.js";
import { ClaimCard } from "./components/ClaimCard.jsx";

const DEFAULT_EMPLOYEES = [
  { employee_id: "emp-001", name: "Asha Rao", department: "Engineering" },
  { employee_id: "emp-002", name: "Rohan Mehta", department: "Design" },
  { employee_id: "emp-003", name: "Priya Nair", department: "Operations" }
];

function truncateSnippet(text, maxLength = 160) {
  if (!text) return "";
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength).trimEnd()}...`;
}

export default function App() {
  const [employees, setEmployees] = useState(DEFAULT_EMPLOYEES);
  const [employeeId, setEmployeeId] = useState("emp-001");
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [offlineMode, setOfflineMode] = useState(false);
  const [ragUnavailable, setRagUnavailable] = useState(false);
  const [claimsById, setClaimsById] = useState({});

  useEffect(() => {
    let active = true;

    fetchHealth()
      .then((health) => {
        if (!active) return;
        setOfflineMode(Boolean(health.offline));
        setRagUnavailable(health.rag_service?.ok === false);
      })
      .catch(() => {
        if (!active) return;
        setRagUnavailable(true);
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
        // Keep default synthetic employees if API is not reachable yet.
      });

    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(event) {
    event.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || loading) return;

    setError("");
    const history = messages.map((m) => ({ role: m.role, content: m.text }));
    const userMsg = { id: `u-${Date.now()}`, role: "user", text: trimmed };

    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setLoading(true);

    try {
      const result = await sendChat({
        employee_id: employeeId,
        message: trimmed,
        history
      });

      if (typeof result.offline === "boolean") {
        setOfflineMode(result.offline);
      }

      // Store any server-returned draft claims by claim_id.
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
        toolCalls: result.tool_calls || []
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setError(err.message || "Something went wrong while contacting the assistant.");
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirmClaim(claimId) {
    const data = await confirmClaim(claimId, employeeId);
    setClaimsById((prev) => ({ ...prev, [claimId]: data.claim }));
  }

  async function handleCancelClaim(claimId) {
    const data = await cancelClaim(claimId, employeeId);
    setClaimsById((prev) => ({ ...prev, [claimId]: data.claim }));
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1>Northwind HR Policy Assistant</h1>
          <p className="subtitle">Ask policy questions, check leave, or draft an expense claim</p>
        </div>
        <label className="employee-picker">
          <span>Employee</span>
          <select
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
        </label>
      </header>

      {offlineMode && (
        <div className="banner banner-offline" role="status">
          Offline mode is active (no API key configured; using keyword router).
        </div>
      )}

      {ragUnavailable && (
        <div className="banner banner-warning" role="status">
          RAG service is currently unavailable. Policy search may not return results.
        </div>
      )}

      {error && (
        <div className="banner banner-error" role="alert">
          {error}
        </div>
      )}

      <main className="chat-window" aria-label="Chat messages">
        {messages.length === 0 && (
          <p className="empty-state">
            Try asking: &ldquo;What is the home office allowance?&rdquo;, &ldquo;How much leave do I
            have?&rdquo;, or &ldquo;Draft an expense claim of 3500 rupees for a hotel stay&rdquo;.
          </p>
        )}

        {messages.map((msg) => (
          <article key={msg.id} className={`message message-${msg.role}`}>
            <div className="message-role">{msg.role === "user" ? "You" : "Assistant"}</div>
            {/* Plain text rendering only — never use dangerouslySetInnerHTML */}
            <div className="message-text">{msg.text}</div>

            {msg.role === "assistant" && msg.toolCalls?.length > 0 && (
              <div className="meta-section">
                <div className="meta-label">Tools called</div>
                <ul className="tool-list">
                  {msg.toolCalls.map((call, idx) => (
                    <li key={`${msg.id}-tool-${idx}`} className="tool-pill">
                      {call.name}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {msg.role === "assistant" && msg.sources?.length > 0 && (
              <div className="meta-section">
                <div className="meta-label">Sources</div>
                <ul className="source-list">
                  {msg.sources.map((src, idx) => (
                    <li key={`${msg.id}-src-${idx}`} className="source-item">
                      <strong>{src.doc_id}</strong>: {truncateSnippet(src.text)}
                    </li>
                  ))}
                </ul>
              </div>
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
        ))}

        {loading && (
          <div className="loading-indicator" role="status">
            Thinking...
          </div>
        )}
      </main>

      <form className="chat-form" onSubmit={handleSubmit}>
        <input
          type="text"
          aria-label="Message"
          placeholder="Ask an HR policy question..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={loading}
          maxLength={1000}
        />
        <button type="submit" className="btn-primary" disabled={loading || !input.trim()}>
          {loading ? "Sending..." : "Send"}
        </button>
      </form>
    </div>
  );
}
