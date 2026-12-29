import { useState } from "react";

const STATUS_LABELS = {
  draft: "Draft",
  submitted: "Submitted",
  cancelled: "Cancelled"
};

/**
 * Displays a drafted expense claim using ONLY the server's stored draft object
 * (from tool_calls output), never from the model's reply text.
 */
export function ClaimCard({ claim, onConfirm, onCancel }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const isDraft = claim.status === "draft";
  const statusLabel = STATUS_LABELS[claim.status] || claim.status;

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
    <div className="claim-card" data-testid={`claim-card-${claim.claim_id}`}>
      <div className="claim-header">
        <strong>Expense Claim</strong>
        <span className={`claim-status status-${claim.status}`}>{statusLabel}</span>
      </div>
      <dl className="claim-details">
        <div>
          <dt>Claim ID</dt>
          <dd>{claim.claim_id}</dd>
        </div>
        <div>
          <dt>Amount</dt>
          <dd>{claim.amount} rupees</dd>
        </div>
        <div>
          <dt>Category</dt>
          <dd>{claim.category}</dd>
        </div>
        <div>
          <dt>Description</dt>
          <dd>{claim.description}</dd>
        </div>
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
