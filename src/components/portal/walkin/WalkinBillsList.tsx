"use client";

import { useCallback, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import PortalButton from "@/components/portal/PortalButton";
import type { WalkinBill } from "@/lib/data/contract";

/**
 * Shared between the pharmacy page ("today's walk-in bills", no void) and the
 * admin visits page ("all walk-in bills" with Void) — admin is the only role
 * that can void, so the void column/action only renders when canVoid is true.
 */
export default function WalkinBillsList({
  canVoid = false,
  pageSize = 50,
  title = "Walk-in bills",
}: {
  canVoid?: boolean;
  pageSize?: number;
  title?: string;
}) {
  const [search, setSearch] = useState("");
  const [voidingId, setVoidingId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [voidError, setVoidError] = useState<string | null>(null);

  const fetcher = useCallback(() => data.listWalkinBills({ search: search || undefined }, { pageSize }), [search, pageSize]);
  const { data: result, loading, refetch } = useContractQuery(fetcher, undefined);

  async function handleVoid(bill: WalkinBill) {
    setVoidError(null);
    if (voidReason.trim().length < 5) {
      setVoidError("A reason of at least 5 characters is required.");
      return;
    }
    const res = await data.voidWalkinBill(bill.id, voidReason.trim());
    if (!res.ok) {
      setVoidError(res.code === "BILL_ALREADY_VOIDED" ? "This bill has already been voided." : res.message);
      return;
    }
    setVoidingId(null);
    setVoidReason("");
    refetch();
  }

  return (
    <div className="mt-8">
      <h2 className="mb-2 font-semibold text-navy">{title}</h2>
      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search by W-number or customer name…"
        className="mb-2 w-full max-w-sm rounded-md border border-line px-3 py-2 text-sm"
      />
      {loading && <p className="text-sm text-navy/60">Loading…</p>}
      {result && result.items.length === 0 && <p className="text-sm text-navy/60">No walk-in bills found.</p>}
      {result && result.items.length > 0 && (
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line text-navy/60">
              <th className="py-2">Bill #</th>
              <th className="py-2">Customer</th>
              <th className="py-2">Total</th>
              <th className="py-2">Status</th>
              <th className="py-2">Served by</th>
              <th className="py-2">Date</th>
              <th className="py-2"></th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((b) => (
              <tr key={b.id} className={`border-b border-line/60 ${b.status === "voided" ? "opacity-60" : ""}`}>
                <td className="py-2 font-medium">{b.walkinBillCode}</td>
                <td className="py-2">{b.customerName}</td>
                <td className="py-2">{b.grandTotal}</td>
                <td className="py-2">
                  {b.status === "voided" ? <span className="font-semibold text-red-600">VOIDED</span> : <span className="text-navy/60">Active</span>}
                </td>
                <td className="py-2">{b.servedByUsername ?? "—"}</td>
                <td className="py-2">{new Date(b.createdAt).toLocaleString()}</td>
                <td className="py-2">
                  <div className="flex items-center gap-2">
                    <button onClick={() => window.open(`/portal/print/walkin-bill/${b.id}?format=thermal&reprint=1`, "_blank")} className="text-blue underline">
                      Thermal
                    </button>
                    <button onClick={() => window.open(`/portal/print/walkin-bill/${b.id}?format=a4&reprint=1`, "_blank")} className="text-blue underline">
                      A4
                    </button>
                    {canVoid && b.status === "active" && (
                      <button onClick={() => setVoidingId(b.id)} className="text-red-600 underline">
                        Void
                      </button>
                    )}
                  </div>
                  {canVoid && voidingId === b.id && (
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        value={voidReason}
                        onChange={(e) => setVoidReason(e.target.value)}
                        placeholder="Reason (min 5 characters)"
                        className="rounded-md border border-line px-2 py-1 text-xs"
                      />
                      <PortalButton variant="danger" onClick={() => handleVoid(b)} className="px-2 py-1 text-xs">
                        Confirm void
                      </PortalButton>
                      <button
                        onClick={() => {
                          setVoidingId(null);
                          setVoidReason("");
                          setVoidError(null);
                        }}
                        className="text-xs text-navy/60 underline"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {voidError && <p className="mt-2 text-sm text-red-600">{voidError}</p>}
    </div>
  );
}
