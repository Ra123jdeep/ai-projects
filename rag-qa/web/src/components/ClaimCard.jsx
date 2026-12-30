import { useState } from "react";

const STATUS_LABELS = {
  draft: "Draft",
  submitted: "Submitted",
  cancelled: "Cancelled"
};

function formatServerTimestamp(claim) {
  const raw = claim.submitted_at || claim.created_at;
  if (!raw) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleString([], {
    dateStyle: "medium",
    timeStyle: "short"
  });
}

/**
 * Receipt-style expense claim card using ONLY the server's stored draft object
 * (from tool_calls output), never from the model's reply text.
 */
export function ClaimCard({ claim, onConfirm, onCancel }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const isDraft = claim.status === "draft";
  const statusLabel = STATUS_LABELS[claim.status] || claim.status;
  const formattedTime = formatServerTimestamp(claim);

  async function handleAction(actionFn) {
    setBusy(true);
    setError("");
    try {
      await actionFn(claim.claim_id);
    } catch (err) {
      setError(err.message || "Could not update this claim. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="claim-receipt" data-testid={`claim-card-${claim.claim_id}`}>
      <div className="receipt-header">
        <div>
          <div className="receipt-title">Expense Claim Receipt</div>
          <div className="receipt-id">{claim.claim_id}</div>
        </div>
        <span className={`claim-status status-${claim.status}`}>{statusLabel}</span>
      </div>

      <div className="receipt-amount">{claim.amount} rupees</div>

      <dl className="receipt-details">
        <div className="receipt-row">
          <dt>Category</dt>
          <dd>{claim.category}</dd>
        </div>
        <div className="receipt-row">
          <dt>Description</dt>
          <dd>{claim.description}</dd>
        </div>
        {formattedTime && (
          <div className="receipt-row">
            <dt>{claim.submitted_at ? "Submitted" : "Created"}</dt>
            <dd>{formattedTime}</dd>
          </div>
        )}
      </dl>

      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}

      <div className="claim-actions">
        <button
          type="button"
          className="btn-primary"
          disabled={!isDraft || busy}
          onClick={() => handleAction(onConfirm)}
        >
          Confirm
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={!isDraft || busy}
          onClick={() => handleAction(onCancel)}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
