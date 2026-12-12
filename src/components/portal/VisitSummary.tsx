"use client";

import { useCallback } from "react";
import type { Visit } from "@/lib/data/contract";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { sumTotals } from "@/lib/money";

/**
 * Shows reception charges total + pharmacy medicine total = grand total for a visit
 * that has reached `prescribed` or later (Addendum 6/7/8, correction E). For a visit
 * still `waiting`/`in_consultation` (no charges draft yet), falls back to the
 * prefilled `consultationFee` as the running total. Never reads `consultationFee`
 * once a charges draft exists — the charges lines are the source of truth (correction A).
 */
export default function VisitSummary({ visit }: { visit: Visit }) {
  const hasChargesDraft = visit.status !== "waiting" && visit.status !== "in_consultation";

  const fetchCharges = useCallback(() => data.getVisitCharges(visit.id), [visit.id]);
  const { data: charges, loading: chargesLoading, error: chargesError } = useContractQuery(fetchCharges);

  const fetchBill = useCallback(() => data.getBill(visit.id), [visit.id]);
  const { data: bill, loading: billLoading } = useContractQuery(fetchBill);

  if (!hasChargesDraft) {
    return (
      <div className="rounded-md border border-line bg-white p-4 text-sm">
        <h4 className="mb-2 font-semibold text-navy">Visit summary</h4>
        <div className="flex justify-between py-1">
          <span className="text-navy/70">Consultation fee (prefilled)</span>
          <span>{visit.consultationFee}</span>
        </div>
        <div className="mt-1 flex justify-between border-t border-line py-1 font-semibold text-navy">
          <span>Running total</span>
          <span>{visit.consultationFee}</span>
        </div>
      </div>
    );
  }

  // Pharmacy-role callers get FORBIDDEN from getVisitCharges by design — show the
  // finalized flag only, never the amounts (Addendum 7/8, correction B/C).
  if (chargesError) {
    return (
      <div className="rounded-md border border-line bg-white p-4 text-sm">
        <h4 className="mb-2 font-semibold text-navy">Visit summary</h4>
        <p className="text-navy/60">{visit.chargesFinalizedAt ? "Charges finalized." : "Charges not yet finalized."}</p>
      </div>
    );
  }

  const loading = chargesLoading || billLoading;
  const chargesTotal = charges?.total ?? 0;
  const medicineTotal = bill?.medicineTotal ?? 0;
  const grandTotal = sumTotals([chargesTotal, medicineTotal]);

  return (
    <div className="rounded-md border border-line bg-white p-4 text-sm">
      <h4 className="mb-2 font-semibold text-navy">Visit summary</h4>
      {loading && <p className="text-navy/60">Loading…</p>}
      {!loading && charges && (
        <>
          {charges.lines.map((line) => (
            <div key={line.id} className="flex justify-between py-1">
              <span className="text-navy/70">{line.description}</span>
              <span>{line.amount ?? "—"}</span>
            </div>
          ))}
          <div className="flex justify-between py-1">
            <span className="text-navy/70">Reception charges total</span>
            <span>{chargesTotal}</span>
          </div>
          <div className="flex justify-between py-1">
            <span className="text-navy/70">Medicine total</span>
            <span>{bill ? medicineTotal : "— (not yet dispensed)"}</span>
          </div>
          <div className="mt-1 flex justify-between border-t border-line py-1 font-semibold text-navy">
            <span>Grand total</span>
            <span>{grandTotal}</span>
          </div>
          {!charges.finalized && <p className="mt-2 text-xs text-amber-700">Charges not yet finalized by reception.</p>}
        </>
      )}
    </div>
  );
}
