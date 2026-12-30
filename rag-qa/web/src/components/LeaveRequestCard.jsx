import { useState } from "react";

const STATUS_LABELS = {
  draft: "Draft",
  submitted: "Submitted",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled"
};

export function LeaveRequestCard({ request, onSubmit, onCancel }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const isDraft = request.status === "draft";
  const canCancel = request.status === "draft" || request.status === "submitted";

  async function handleAction(fn) {
    setBusy(true);
    setError("");
    try {
      await fn(request.id);
    } catch (err) {
      setError(err.message || "Could not update leave request.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="claim-receipt" data-testid={`leave-card-${request.id}`}>
      <div className="receipt-header">
        <div>
          <div className="receipt-title">Leave Request</div>
          <div className="receipt-id">{request.id}</div>
        </div>
        <span className={`claim-status status-${request.status}`}>
          {STATUS_LABELS[request.status] || request.status}
        </span>
      </div>

      <dl className="receipt-details">
        <div className="receipt-row">
          <dt>Dates</dt>
          <dd>
            {request.start_date} to {request.end_date} ({request.days} day(s))
          </dd>
        </div>
        <div className="receipt-row">
          <dt>Type</dt>
          <dd>{request.leave_type}</dd>
        </div>
        <div className="receipt-row">
          <dt>Reason</dt>
          <dd>{request.reason}</dd>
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
          onClick={() => handleAction(onSubmit)}
        >
          Submit
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={!canCancel || busy}
          onClick={() => handleAction(onCancel)}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
