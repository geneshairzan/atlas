"use client";

import { useActionState, useRef, useEffect } from "react";
import type { ActionState } from "./action-state";

type Props = {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children: React.ReactNode;
  submitLabel?: string;
  submitClass?: string;
  className?: string;
  /** Ask for confirmation before submitting. */
  confirm?: string;
  /** Ask only when form field `field` equals `value`. */
  confirmWhen?: { field: string; value: string; message: string };
  resetOnSuccess?: boolean;
  inline?: boolean;
};

export function ActionForm({ action, children, submitLabel = "Save", submitClass = "dn-btn dn-btn--primary", className, confirm, confirmWhen, resetOnSuccess, inline }: Props) {
  const [state, formAction, pending] = useActionState(action, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok && resetOnSuccess) ref.current?.reset();
  }, [state, resetOnSuccess]);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    if (confirm && !window.confirm(confirm)) e.preventDefault();
    if (confirmWhen) {
      const v = new FormData(e.currentTarget).get(confirmWhen.field);
      if (v === confirmWhen.value && !window.confirm(confirmWhen.message)) e.preventDefault();
    }
  }

  return (
    <form ref={ref} action={formAction} onSubmit={onSubmit} className={className ?? (inline ? "dn-form-inline" : "dn-form")}>
      {children}
      <div className="dn-form-actions">
        <button type="submit" className={submitClass} disabled={pending}>
          {pending ? "Working…" : submitLabel}
        </button>
        {state?.error && <span className="dn-error" role="alert">{state.error}</span>}
        {state?.ok && state.message && <span className="dn-ok" role="status">{state.message}</span>}
      </div>
      {state?.clientId && <div className="dn-secret"><div className="dn-hint">Client ID</div><div className="dn-secret-row"><code>{state.clientId}</code><button type="button" className="dn-btn dn-btn--sm" onClick={() => navigator.clipboard?.writeText(state.clientId!)}>Copy</button></div></div>}
      {state?.secret && <SecretBox label={state.secretLabel ?? "Copy this now. It is shown only once."} value={state.secret} />}
    </form>
  );
}

export function SecretBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="dn-secret">
      <div className="dn-hint">{label}</div>
      <div className="dn-secret-row">
        <code>{value}</code>
        <button type="button" className="dn-btn dn-btn--sm" onClick={() => navigator.clipboard?.writeText(value)}>Copy</button>
      </div>
    </div>
  );
}
