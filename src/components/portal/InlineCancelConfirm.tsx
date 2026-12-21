"use client";

import { useState } from "react";

const MIN_REASON_LENGTH = 5;

/**
 * Addendum 23, Stage 3.3: inline reason + confirm/cancel UI for cancelling a
 * visit, replacing the browser prompt()/alert()/confirm() this previously
 * used. Reason is required (>= 5 chars, validated client-side); the actual
 * cancel_visit RPC error (INVALID_TRANSITION/CHARGES_LOCKED/FORBIDDEN, via
 * friendlyErrorMessage) is surfaced inline, never as an alert().
 */
export default function InlineCancelConfirm({
  submitting,
  error,
  onConfirm,
  onCancel,
}: {
  submitting: boolean;
  error: string | null;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState("");
  const tooShort = reason.trim().length > 0 && reason.trim().length < MIN_REASON_LENGTH;
  const canSubmit = reason.trim().length >= MIN_REASON_LENGTH && !submitting;

  return (
    <span className="flex flex-col gap-1">
      <span className="flex items-center gap-1">
        <input
          autoFocus
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Reason (min 5 characters)"
          className="w-48 rounded border border-line px-1.5 py-0.5 text-xs"
        />
        <button
          onClick={() => canSubmit && onConfirm(reason.trim())}
          disabled={!canSubmit}
          className="text-red-600 underline disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? "Cancelling…" : "Confirm cancel"}
        </button>
        <button onClick={onCancel} className="text-navy/50 underline">
          Back
        </button>
      </span>
      {tooShort && <span className="text-xs text-red-600">Reason must be at least {MIN_REASON_LENGTH} characters.</span>}
      {error && <span className="text-xs text-red-600">{error}</span>}
    </span>
  );
}
