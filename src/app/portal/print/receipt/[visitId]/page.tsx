"use client";

import { useCallback, useEffect, useRef } from "react";
import { useParams } from "next/navigation";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useSettings, useCurrentUser } from "@/lib/data/hooks";
import type { Result } from "@/lib/data/contract";
import { formatMoney } from "@/lib/money";
import ThermalPage, { type ThermalPageHandle } from "@/components/portal/print/ThermalPage";

export default function ReceiptPrintPage() {
  const { visitId } = useParams<{ visitId: string }>();
  const { data: settings } = useSettings();
  const { data: currentUser, loading: userLoading } = useCurrentUser();

  // Addendum 22, item 4: this is the pharmacy thermal receipt — reception has
  // its own receipt-reception route. Restricted to pharmacy/admin because the
  // layout below assumes a medicine-only bill (no Consultation line) and
  // calls get_visit_ledger_summary(..., 'medicine'), which 0029 already
  // restricts to pharmacy/admin — this gate just turns that into a clean
  // message instead of a raw FORBIDDEN error reaching reception.
  const isAllowedRole = currentUser?.role === "pharmacy" || currentUser?.role === "admin";

  const fetchData = useCallback(async () => {
    const billRes = await data.getBill(visitId);
    if (!billRes.ok) return billRes as Result<never>;
    if (!billRes.data) return { ok: false as const, code: "NOT_FOUND" as const, message: "Bill not found." };
    const visitRes = await data.getVisit(visitId);
    if (!visitRes.ok) return visitRes as Result<never>;
    const patientRes = await data.getPatient(visitRes.data.patientId);
    if (!patientRes.ok) return patientRes as Result<never>;
    const billItemsRes = await data.getBillItems(billRes.data.id);
    if (!billItemsRes.ok) return billItemsRes as Result<never>;
    const ledgerRes = await data.getVisitLedgerSummary(visitId, "medicine");
    if (!ledgerRes.ok) return ledgerRes as Result<never>;
    return { ok: true as const, data: { bill: billRes.data, visit: visitRes.data, patient: patientRes.data, billItems: billItemsRes.data, ledger: ledgerRes.data } };
  }, [visitId]);

  const { data: result, loading, error } = useContractQuery(fetchData, undefined);

  // Auto-print exactly once per page load — see the prescription print page
  // for why a ref guard is needed against useContractQuery's ~10s polling.
  const hasAutoPrinted = useRef(false);
  const thermalRef = useRef<ThermalPageHandle>(null);
  useEffect(() => {
    if (result && !hasAutoPrinted.current) {
      hasAutoPrinted.current = true;
      const t = setTimeout(() => thermalRef.current?.print(), 300);
      return () => clearTimeout(t);
    }
  }, [result]);

  if (userLoading || loading) return <p className="p-8 text-navy/60">Loading…</p>;
  if (!isAllowedRole) return <p className="p-8 text-red-600">This receipt is only available to pharmacy and admin.</p>;
  if (error || !result) return <p className="p-8 text-red-600">{error ?? "Could not load receipt."}</p>;

  const { bill, patient, billItems, ledger } = result;
  const isPharmacy = currentUser?.role === "pharmacy";
  // Addendum 27.
  const medicineBillItems = billItems.filter((i) => i.kind !== "test");
  const testBillItems = billItems.filter((i) => i.kind === "test");
  const testsSubtotal = testBillItems.reduce((sum, i) => sum + i.lineTotal, 0);
  const medicinesSubtotal = bill.medicineSubtotal - testsSubtotal;

  return (
    <ThermalPage
      ref={thermalRef}
      actions={
        <button
          onClick={() => thermalRef.current?.print()}
          className="mx-auto mt-4 block w-[72mm] rounded-md bg-blue py-2 font-semibold text-white print:hidden"
        >
          Reprint
        </button>
      }
    >
      <div className="text-black text-xs">
      <div className="mb-2 text-center">
        <p className="font-bold">{settings?.clinicName}</p>
        <p>{settings?.clinicAddress}</p>
        <p>{settings?.clinicPhone}</p>
      </div>
      <div className="mb-2 border-t border-dashed border-black pt-1">
        <p>Receipt #{bill.billNumber}</p>
        <p>{new Date(bill.createdAt).toLocaleString()}</p>
        <p>
          {patient.fullName} ({patient.patientCode})
        </p>
      </div>
      {/* Addendum 27: split by kind — Medicines ('stock'/'service') and
          Tests ('test'). Both sections now show a per-line amount (medicines
          previously showed only name+quantity, with no line amount at all).
          Tests have no separate quantity concept (always 1), so that column
          is omitted for them. Skipped/unpriced tests never produce a
          bill_items row at all, so they can never appear here. */}
      {medicineBillItems.length > 0 && (
        <>
          <p className="mt-1 font-semibold">Medicines</p>
          <table className="w-full border-t border-dashed border-black pt-1">
            <tbody>
              {medicineBillItems.map((item) => (
                <tr key={item.id}>
                  <td>
                    {item.displayName}
                    {item.source === "pharmacy_added" && <span className="ml-1">*</span>}
                  </td>
                  <td className="text-right">{item.quantity} u</td>
                  <td className="text-right">{formatMoney(item.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {testBillItems.length > 0 && (
        <>
          <p className="mt-1 font-semibold">Tests</p>
          <table className="w-full border-t border-dashed border-black pt-1">
            <tbody>
              {testBillItems.map((item) => (
                <tr key={item.id}>
                  <td>{item.displayName}</td>
                  <td className="text-right">{formatMoney(item.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {billItems.some((i) => i.source === "pharmacy_added") && <p className="mt-1 text-[10px]">* added by pharmacy</p>}
      <div className="mt-2 border-t border-dashed border-black pt-1">
        {/* Addendum 22, item 4: pharmacy's view is medicine-only — omit the
            Consultation line entirely rather than showing a misleading
            "Consultation Rs 0" (the fee is zeroed for pharmacy's bill read,
            per Addendum 12/13's existing invariant). */}
        {!isPharmacy && (
          <div className="flex justify-between">
            <span>Consultation</span>
            <span>{formatMoney(bill.consultationFee)}</span>
          </div>
        )}
        <div className="flex justify-between">
          <span>Medicines subtotal</span>
          <span>{formatMoney(medicinesSubtotal)}</span>
        </div>
        {testBillItems.length > 0 && (
          <div className="flex justify-between">
            <span>Tests subtotal</span>
            <span>{formatMoney(testsSubtotal)}</span>
          </div>
        )}
        {bill.discountPercent > 0 && (
          <div className="flex justify-between">
            <span>Discount ({bill.discountPercent}%)</span>
            <span>-{formatMoney(bill.discountAmount)}</span>
          </div>
        )}
        <div className="flex justify-between font-bold">
          <span>Total</span>
          <span>{formatMoney(bill.grandTotal)}</span>
        </div>
        {ledger.pending > 0 && (
          <>
            <div className="flex justify-between">
              {/* Addendum 27: reworded from "Medicine received"/"Medicine
                  pending at billing" to plain "Received"/"Pending at
                  billing" — the ledger total now includes tests, not
                  medicines alone. Local to this pharmacy-role branch only;
                  reception's own receipt already used "Received"/"Pending". */}
              <span>Received</span>
              <span>{formatMoney(ledger.totalPaid)}</span>
            </div>
            <div className="flex justify-between font-bold">
              <span>Pending at billing</span>
              <span>{formatMoney(ledger.pending)}</span>
            </div>
          </>
        )}
      </div>
      <p className="mt-3 text-center">{settings?.receiptFooter}</p>
      </div>
    </ThermalPage>
  );
}
