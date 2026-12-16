"use client";

import { useCallback, useEffect, useRef } from "react";
import { useParams } from "next/navigation";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useSettings } from "@/lib/data/hooks";
import type { Result } from "@/lib/data/contract";

export default function ReceiptPrintPage() {
  const { visitId } = useParams<{ visitId: string }>();
  const { data: settings } = useSettings();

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
    return { ok: true as const, data: { bill: billRes.data, visit: visitRes.data, patient: patientRes.data, billItems: billItemsRes.data } };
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

  const { bill, patient, billItems } = result;

  return (
    <div className="mx-auto w-[80mm] bg-white p-3 text-black text-xs print:p-1">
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
      <table className="w-full border-t border-dashed border-black pt-1">
        <tbody>
          {billItems.map((item) => (
            <tr key={item.id}>
              <td>
                {item.medicineName}
                {item.source === "pharmacy_added" && <span className="ml-1">*</span>}
              </td>
              <td className="text-right">{item.quantity} u</td>
            </tr>
          ))}
        </tbody>
      </table>
      {billItems.some((i) => i.source === "pharmacy_added") && <p className="mt-1 text-[10px]">* added by pharmacy</p>}
      <div className="mt-2 border-t border-dashed border-black pt-1">
        <div className="flex justify-between">
          <span>Consultation</span>
          <span>{bill.consultationFee}</span>
        </div>
        <div className="flex justify-between">
          <span>Medicines</span>
          <span>{bill.medicineSubtotal}</span>
        </div>
        {bill.discountPercent > 0 && (
          <div className="flex justify-between">
            <span>Discount ({bill.discountPercent}%)</span>
            <span>-{bill.discountAmount}</span>
          </div>
        )}
        <div className="flex justify-between font-bold">
          <span>Total</span>
          <span>{bill.grandTotal}</span>
        </div>
      </div>
      <p className="mt-3 text-center">{settings?.receiptFooter}</p>

      <button onClick={() => window.print()} className="mt-4 w-full rounded-md bg-blue py-2 font-semibold text-white print:hidden">
        Reprint
      </button>
    </div>
  );
}
