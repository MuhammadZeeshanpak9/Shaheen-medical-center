"use client";

import { useCallback, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import ReceivePaymentAction from "@/components/portal/ReceivePaymentAction";
import type { ReceivableListRow } from "@/lib/data/contract";
import { formatMoney } from "@/lib/money";

/**
 * Admin-only receivables list (Addendum 21, item h) — every pending
 * identity+scope balance, a drill-in to its entry history, a receive-payment
 * action (admin may receive against any scope), and a write-off action. No
 * "Daily collections" summary — out of scope per the user's own amendment.
 */
export default function AdminReceivablesPage() {
  const { data: rows, loading, refetch } = useContractQuery(() => data.listReceivables(), undefined);
  const [selected, setSelected] = useState<ReceivableListRow | null>(null);

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="mb-4 font-display text-xl font-semibold text-navy">Receivables</h1>

      {loading && <p className="text-navy/60">Loading…</p>}
      {rows && rows.length === 0 && <p className="text-navy/60">No pending balances.</p>}

      {rows && rows.length > 0 && (
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line text-navy/60">
              <th className="py-2">Identity</th>
              <th className="py-2">Scope</th>
              <th className="py-2">Balance</th>
              <th className="py-2">Last activity</th>
              <th className="py-2"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={`${row.scope}-${row.patientId ?? row.customerPhone}-${i}`} className="border-b border-line/60">
                <td className="py-2">{row.displayName}</td>
                <td className="py-2 capitalize">{row.scope}</td>
                <td className="py-2 font-semibold text-red-700">{formatMoney(row.balance)}</td>
                <td className="py-2 text-navy/60">{new Date(row.lastActivityAt).toLocaleString()}</td>
                <td className="py-2">
                  <button onClick={() => setSelected(row)} className="text-blue underline">
                    Manage
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {selected && (
        <ReceivableDetail
          row={selected}
          onClose={() => setSelected(null)}
          onChanged={() => {
            setSelected(null);
            refetch();
          }}
        />
      )}
    </div>
  );
}

function ReceivableDetail({ row, onClose, onChanged }: { row: ReceivableListRow; onClose: () => void; onChanged: () => void }) {
  const identity = row.patientId ? { patientId: row.patientId } : { customerPhone: row.customerPhone! };
  const fetchEntries = useCallback(() => data.listReceivableEntries(row.scope, identity), [row.scope, row.patientId, row.customerPhone]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data: entries, loading } = useContractQuery(fetchEntries, undefined);

  const [reason, setReason] = useState("");
  const [writeOffAmount, setWriteOffAmount] = useState(String(row.balance));
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleWriteOff() {
    setError(null);
    if (reason.trim().length < 5) {
      setError("A reason of at least 5 characters is required.");
      return;
    }
    const amount = Number(writeOffAmount);
    if (!amount || amount <= 0 || amount > row.balance) {
      setError(`Amount must be a positive number up to the current balance of ${row.balance}.`);
      return;
    }
    setSubmitting(true);
    try {
      const res = await data.writeOffPending({ scope: row.scope, amount, reason: reason.trim(), identity });
      if (!res.ok) {
        setError(res.message);
        return;
      }
      onChanged();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mt-4 rounded-md border border-line bg-white p-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="font-semibold text-navy">
          {row.displayName} — <span className="capitalize">{row.scope}</span> (balance {formatMoney(row.balance)})
        </h3>
        <button onClick={onClose} className="text-sm text-navy/60 underline">
          Close
        </button>
      </div>

      <h4 className="mb-2 text-sm font-semibold text-navy">Receive payment</h4>
      <ReceivePaymentAction balance={row.balance} onReceive={(amount, idempotencyKey) => data.receivePendingPayment({ scope: row.scope, amount, idempotencyKey, identity })} onReceived={onChanged} />

      <h4 className="mt-4 mb-2 text-sm font-semibold text-navy">Write off</h4>
      <div className="flex items-center gap-2">
        <input
          type="number"
          min="0"
          max={row.balance}
          step="0.01"
          value={writeOffAmount}
          onChange={(e) => setWriteOffAmount(e.target.value)}
          className="w-28 rounded border border-line px-2 py-1 text-sm"
        />
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (min 5 characters)" className="flex-1 rounded border border-line px-2 py-1 text-sm" />
        <button onClick={handleWriteOff} disabled={submitting} className="rounded-md border border-red-300 px-3 py-1.5 text-sm font-semibold text-red-700 disabled:cursor-wait disabled:opacity-60">
          {submitting ? "Writing off…" : "Write off"}
        </button>
      </div>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}

      <h4 className="mt-4 mb-2 text-sm font-semibold text-navy">History</h4>
      {loading && <p className="text-sm text-navy/60">Loading…</p>}
      {entries && entries.length === 0 && <p className="text-sm text-navy/60">No entries.</p>}
      {entries && entries.length > 0 && (
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line text-navy/60">
              <th className="py-1">Date</th>
              <th className="py-1">Type</th>
              <th className="py-1">Amount</th>
              <th className="py-1">Note</th>
              <th className="py-1">By</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e, i) => (
              <tr key={i} className="border-b border-line/60">
                <td className="py-1">{new Date(e.createdAt).toLocaleString()}</td>
                <td className="py-1 capitalize">{e.entryType}</td>
                <td className="py-1">{formatMoney(e.amount)}</td>
                <td className="py-1">{e.note ?? "—"}</td>
                <td className="py-1">{e.createdByName}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
