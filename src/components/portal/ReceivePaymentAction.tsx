"use client";

import { useEffect, useRef, useState } from "react";
import type { Result } from "@/lib/data/contract";
import { friendlyErrorMessage } from "@/lib/friendly-error";

/**
 * Shared "receive a pending payment" action — amount field capped at the
 * current balance, idempotency key generated once per mount and only
 * regenerated after a successful submit (mirrors WalkinBillForm's existing
 * pattern exactly). Double-submit guarded with a synchronous ref (Addendum
 * 19 pattern), so a double-click sends exactly once.
 */
export default function ReceivePaymentAction({
  balance,
  onReceive,
  onReceived,
}: {
  balance: number;
  onReceive: (amount: number, idempotencyKey: string) => Promise<Result<{ entryId: string; newBalance: number }>>;
  onReceived?: (newBalance: number) => void;
}) {
  const [amount, setAmount] = useState(String(balance));
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  // Addendum 22, item 1: clamp the amount field down whenever the balance
  // prop drops below the currently-typed amount (e.g. a payment was
  // received elsewhere in the meantime) — never leave a stale amount
  // sitting above the real current balance, which the server would reject
  // anyway. A still-valid typed amount is left untouched.
  const prevBalanceRef = useRef(balance);
  useEffect(() => {
    if (balance === prevBalanceRef.current) return;
    prevBalanceRef.current = balance;
    setAmount((current) => (Number(current) > balance ? String(balance) : current));
  }, [balance]);

  async function handleSubmit() {
    if (submittingRef.current) return;
    const parsed = Number(amount);
    if (!parsed || parsed <= 0 || parsed > balance) {
      setError(`Amount must be a positive number up to the current balance of ${balance}.`);
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const res = await onReceive(parsed, idempotencyKey);
      if (!res.ok) {
        setError(friendlyErrorMessage(res));
        return;
      }
      setIdempotencyKey(crypto.randomUUID());
      onReceived?.(res.data.newBalance);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      <input
        type="number"
        min="0"
        max={balance}
        step="0.01"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        className="w-28 rounded border border-line px-2 py-1 text-sm"
      />
      <button
        onClick={handleSubmit}
        disabled={submitting}
        className="rounded-md bg-blue px-3 py-1.5 text-sm font-semibold text-white disabled:cursor-wait disabled:opacity-60"
      >
        {submitting ? "Receiving…" : "Receive payment"}
      </button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </div>
  );
}
