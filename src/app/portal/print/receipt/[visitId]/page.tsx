"use client";

import { useCallback, useEffect } from "react";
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
    return { ok: true as const, data: { bill: billRes.data, visit: visitRes.data, patient: patientRes.data } };
  }, [visitId]);

  const { data: result, loading, error } = useContractQuery(fetchData, undefined);

  useEffect(() => {
    if (result) {
      const t = setTimeout(() => window.print(), 300);
      return () => clearTimeout(t);
    }
  }, [result]);

  if (loading) return <p className="p-8 text-navy/60">Loading…</p>;
  if (error || !result) return <p className="p-8 text-red-600">{error ?? "Could not load receipt."}</p>;

  const { bill, visit, patient } = result;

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
          {visit.medicines
            .filter((m) => m.medicineId !== null)
            .map((m) => (
              <tr key={m.id}>
                <td>{m.medicineName}</td>
                <td className="text-right">
                  {m.quantity} {m.isPack ? "pk" : "u"}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
      <div className="mt-2 border-t border-dashed border-black pt-1">
        <div className="flex justify-between">
          <span>Consultation</span>
          <span>{bill.consultationFee}</span>
        </div>
        <div className="flex justify-between">
          <span>Medicines</span>
          <span>{bill.medicineTotal}</span>
        </div>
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
