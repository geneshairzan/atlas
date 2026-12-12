"use client";

import { useActionState, useState } from "react";

type State = { error?: string; ok?: string } | undefined;
type Action = (prev: State, form: FormData) => Promise<State>;

/**
 * Approve / reject / request changes (and optionally comment) for a pending changeset or review document.
 * Actions are server actions already bound to their target.
 */
export function ReviewActions({
  approve,
  reject,
  requestChanges,
  approveDisabledReason,
  comment,
  approveLabel = "Approve and apply",
  sticky = false,
}: {
  approve: Action;
  reject: Action;
  requestChanges: Action;
  approveDisabledReason: string | null;
  comment?: Action;
  approveLabel?: string;
  /** Pin to the bottom of the viewport (long documents). */
  sticky?: boolean;
}) {
  const [approveState, approveFn, approving] = useActionState(approve, undefined);
  const [rejectState, rejectFn, rejecting] = useActionState(reject, undefined);
  const [changesState, changesFn, requesting] = useActionState(requestChanges, undefined);
  const [commentState, commentFn, commenting] = useActionState(comment ?? (async () => undefined), undefined);
  const [panel, setPanel] = useState<"none" | "reject" | "changes" | "comment">("none");
  const busy = approving || rejecting || requesting || commenting;
  const state = [approveState, rejectState, changesState, commentState].find((s) => s?.error || s?.ok);

  return (
    <div className={`dn-review-actions${sticky ? " dn-review-actions--sticky" : ""}`}>
      <div className="dn-review-actions__row">
        <form action={approveFn}>
          <button className="dn-btn dn-btn--primary" disabled={busy || !!approveDisabledReason} title={approveDisabledReason ?? undefined}>
            {approving ? "Approving…" : approveLabel}
          </button>
        </form>
        <button type="button" className="dn-btn" disabled={busy} aria-expanded={panel === "changes"} onClick={() => setPanel(panel === "changes" ? "none" : "changes")}>
          Request changes
        </button>
        <button type="button" className="dn-btn dn-btn--danger" disabled={busy} aria-expanded={panel === "reject"} onClick={() => setPanel(panel === "reject" ? "none" : "reject")}>
          Reject
        </button>
        {comment && (
          <button type="button" className="dn-btn" disabled={busy} aria-expanded={panel === "comment"} onClick={() => setPanel(panel === "comment" ? "none" : "comment")}>
            Comment
          </button>
        )}
      </div>
      {approveDisabledReason && <p className="dn-hint">{approveDisabledReason}</p>}
      {panel === "changes" && (
        <form action={changesFn} className="dn-review-actions__form">
          <label htmlFor="dn-changes-note" className="dn-hint">
            What should the agent change? The agent reads this note through the API.
          </label>
          <textarea id="dn-changes-note" name="note" className="dn-textarea" rows={3} required />
          <button className="dn-btn" disabled={busy}>
            {requesting ? "Sending…" : "Send request"}
          </button>
        </form>
      )}
      {panel === "reject" && (
        <form action={rejectFn} className="dn-review-actions__form">
          <label htmlFor="dn-reject-note" className="dn-hint">
            Reason for rejecting (required, kept in the audit log).
          </label>
          <textarea id="dn-reject-note" name="note" className="dn-textarea" rows={3} required />
          <button className="dn-btn dn-btn--danger" disabled={busy}>
            {rejecting ? "Rejecting…" : "Reject changeset"}
          </button>
        </form>
      )}
      {panel === "comment" && (
        <form action={commentFn} className="dn-review-actions__form">
          <label htmlFor="dn-comment-body" className="dn-hint">
            Comment (does not change the status; the agent reads it through the API).
          </label>
          <textarea id="dn-comment-body" name="body" className="dn-textarea" rows={3} required />
          <button className="dn-btn" disabled={busy}>
            {commenting ? "Sending…" : "Add comment"}
          </button>
        </form>
      )}
      {state?.error && (
        <div className="dn-banner dn-banner--danger" role="alert">
          {state.error}
        </div>
      )}
      {state?.ok && (
        <div className="dn-banner" role="status">
          {state.ok}
        </div>
      )}
    </div>
  );
}
