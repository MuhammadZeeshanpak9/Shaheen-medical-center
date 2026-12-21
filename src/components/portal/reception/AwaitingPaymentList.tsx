"use client";

import { useCallback } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { formatMoney } from "@/lib/money";
import ReceivePaymentAction from "@/components/portal/ReceivePaymentAction";

/**
 * Addendum 23, Stage 2.2(c): every patient with a live, outstanding
 * 'charges'-scope balance (regardless of which visit it came from) —
 * reception's own view onto the same ledger PendingBalanceBadge/
 * ReceivePaymentAction already read/write elsewhere. Every figure here comes
 * from list_charges_receivables(); nothing is re-derived client-side.
 */
export default function AwaitingPaymentList() {
  const fetchRows = useCallback(() => data.listChargesReceivables(), []);
  const { data: rows, loading, refetch } = useContractQuery(fetchRows, undefined);

  if (loading) return <p className="text-navy/60">Loading…</p>;
  if (!rows || rows.length === 0) return <p className="text-navy/60">No patients are awaiting a charges payment.</p>;

  return (
    <table className="w-full text-left text-sm">
      <thead>
        <tr className="border-b border-line text-navy/60">
          <th className="py-2">Patient</th>
          <th className="py-2">Phone</th>
          <th className="py-2">Last visit</th>
          <th className="py-2">Due</th>
          <th className="py-2">Action</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.patientId} className="border-b border-line/60">
            <td className="py-2">
              {r.patientName} <span className="text-navy/50">({r.patientCode})</span>
            </td>
            <td className="py-2">{r.phoneDisplay}</td>
            <td className="py-2">{r.lastVisitAt ? new Date(r.lastVisitAt).toLocaleDateString() : "—"}</td>
            <td className="py-2 font-semibold text-red-700">{formatMoney(r.balance)}</td>
            <td className="py-2">
              <ReceivePaymentAction
                balance={r.balance}
                onReceive={(amount, idempotencyKey) =>
                  data.receivePendingPayment({ scope: "charges", amount, idempotencyKey, identity: { patientId: r.patientId } })
                }
                onReceived={refetch}
              />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
