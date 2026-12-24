"use client";

import { useCallback, useEffect, useRef } from "react";
import { useParams } from "next/navigation";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useSettings, useActiveDoctors } from "@/lib/data/hooks";
import { A4Letterhead } from "@/components/portal/print/A4Letterhead";
import type { Result } from "@/lib/data/contract";
import { formatMoney } from "@/lib/money";

/**
 * A4 reception charges receipt (Addendum 6), separate from the pharmacy
 * thermal medicine receipt. Built compact/A4-friendly so a later 80mm
 * variant is a one-line change, matching the clinic's actual hardware.
 */
export default function ReceptionReceiptPrintPage() {
  const { visitId } = useParams<{ visitId: string }>();
  const { data: settings } = useSettings();
  const { data: doctors } = useActiveDoctors();

  const fetchData = useCallback(async () => {
    const visitRes = await data.getVisit(visitId);
    if (!visitRes.ok) return visitRes as Result<never>;
    if (!visitRes.data.chargesFinalizedAt) {
      return { ok: false as const, code: "CHARGES_NOT_FINALIZED" as const, message: "Charges have not been finalized for this visit yet." };
    }
    const patientRes = await data.getPatient(visitRes.data.patientId);
    if (!patientRes.ok) return patientRes as Result<never>;
    const chargesRes = await data.getVisitCharges(visitId);
    if (!chargesRes.ok) return chargesRes as Result<never>;
    const ledgerRes = await data.getVisitLedgerSummary(visitId, "charges");
    if (!ledgerRes.ok) return ledgerRes as Result<never>;
    return { ok: true as const, data: { visit: visitRes.data, patient: patientRes.data, charges: chargesRes.data, ledger: ledgerRes.data } };
  }, [visitId]);

  const { data: result, loading, error } = useContractQuery(fetchData, undefined);

  // Auto-print exactly once per page load — see the prescription print page
  // for why a ref guard is needed against useContractQuery's ~10s polling.
  const hasAutoPrinted = useRef(false);
  useEffect(() => {
    if (result && !hasAutoPrinted.current) {
      hasAutoPrinted.current = true;
      const t = setTimeout(() => window.print(), 300);
      return () => clearTimeout(t);
    }
  }, [result]);

  if (loading) return <p className="p-8 text-navy/60">Loading…</p>;
  if (error || !result) return <p className="p-8 text-red-600">{error ?? "Could not load receipt."}</p>;

  const { visit, patient, charges, ledger } = result;
  const doctorName = doctors?.find((d) => d.id === visit.doctorId)?.fullName ?? "—";
  const isRevised = (visit.receiptRevision ?? 1) > 1;

  const showLetterhead = settings?.printLetterheadOnA4 ?? true;

  return (
    <A4Letterhead showLetterhead={showLetterhead} footerAddress={settings?.clinicAddress}>
      {!showLetterhead && (
        <div className="mb-6 border-b border-black pb-3 text-center">
          <h1 className="text-xl font-bold">{settings?.clinicName}</h1>
          <p className="text-sm">{settings?.clinicAddress}</p>
          <p className="text-sm">{settings?.clinicPhone}</p>
        </div>
      )}

      <div className="mb-4 flex justify-between text-sm">
        <div>
          <p>
            <strong>Receipt #:</strong> {visit.receiptNumber}
            {isRevised && <span className="ml-2 font-semibold text-red-700">Revised (rev {visit.receiptRevision})</span>}
          </p>
          <p>
            <strong>Patient:</strong> {patient.fullName} ({patient.patientCode})
          </p>
          <p>
            <strong>Doctor:</strong> {doctorName}
          </p>
        </div>
        <p>{visit.chargesFinalizedAt && new Date(visit.chargesFinalizedAt).toLocaleString()}</p>
      </div>

      <table className="mt-1 w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-black text-left">
            <th className="py-1">Description</th>
            <th className="py-1 text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          {charges.lines.map((line) => (
            <tr key={line.id} className="border-b border-black/30">
              <td className="py-1">{line.description}</td>
              <td className="py-1 text-right">{line.amount != null ? formatMoney(line.amount) : null}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* Addendum 28: this list is the doctor's prescribed test names, fixed
          before pharmacy ever runs dispense_visit. It intentionally never
          reflects pharmacy-side removals or pharmacy-added tests at
          dispense time — reception prints before pharmacy bills. */}
      {charges.prescribedTestNames.length > 0 && (
        <div className="mt-2 text-sm">
          <p className="font-semibold">Tests (billed at pharmacy)</p>
          <p>{charges.prescribedTestNames.join(", ")}</p>
        </div>
      )}

      <div className="mt-2 flex justify-end border-t border-black pt-1 text-sm font-bold">
        <span className="mr-8">Total</span>
        <span>{formatMoney(charges.total)}</span>
      </div>
      {ledger.pending > 0 && (
        <>
          <div className="flex justify-end text-sm">
            <span className="mr-8">Received (at billing)</span>
            <span>{formatMoney(ledger.totalPaid)}</span>
          </div>
          <div className="flex justify-end text-sm font-bold text-red-700">
            <span className="mr-8">Pending at billing</span>
            <span>{formatMoney(ledger.pending)}</span>
          </div>
        </>
      )}

      <p className="mt-6 text-center text-sm">{settings?.receiptFooter}</p>

      <button onClick={() => window.print()} className="mt-8 rounded-md bg-blue px-4 py-2 text-sm font-semibold text-white print:hidden">
        Reprint
      </button>
    </A4Letterhead>
  );
}
