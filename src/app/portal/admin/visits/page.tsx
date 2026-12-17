"use client";

import { useCallback, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useActiveDoctors } from "@/lib/data/hooks";
import { sumTotals } from "@/lib/money";
import type { Visit } from "@/lib/data/contract";
import AdminWalkinBillsSection from "@/components/portal/admin/AdminWalkinBillsSection";

/** Reception charges total + medicine total + grand total per visit (Addendum 6/7/8). */
function VisitTotalsCells({ visit }: { visit: Visit }) {
  const fetchCharges = useCallback(() => data.getVisitCharges(visit.id), [visit.id]);
  const { data: charges } = useContractQuery(fetchCharges);
  const fetchBill = useCallback(() => data.getBill(visit.id), [visit.id]);
  const { data: bill } = useContractQuery(fetchBill);

  if (visit.status === "waiting" || visit.status === "in_consultation") {
    return (
      <>
        <td className="py-2 text-navy/50">—</td>
        <td className="py-2 text-navy/50">—</td>
        <td className="py-2">{visit.consultationFee}</td>
      </>
    );
  }

  const chargesTotal = charges?.total ?? 0;
  const medicineTotal = bill?.medicineTotal ?? 0;
  return (
    <>
      <td className="py-2">{chargesTotal}</td>
      <td className="py-2">{bill ? medicineTotal : "—"}</td>
      <td className="py-2 font-semibold">{sumTotals([chargesTotal, medicineTotal])}</td>
    </>
  );
}

export default function AdminVisitsPage() {
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const { data: doctors } = useActiveDoctors();

  const fetcher = useCallback(
    () =>
      data.getAllVisits(
        { fromDate: fromDate ? new Date(fromDate).toISOString() : undefined, toDate: toDate ? new Date(toDate).toISOString() : undefined },
        { pageSize: 100 },
      ),
    [fromDate, toDate],
  );
  const { data: result, loading } = useContractQuery(fetcher, undefined);

  function doctorName(doctorId: string | null) {
    return doctors?.find((d) => d.id === doctorId)?.fullName ?? "—";
  }

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="mb-4 font-display text-xl font-semibold text-navy">All visits</h1>

      <div className="mb-4 flex gap-3">
        <label className="flex flex-col gap-1 text-sm text-navy">
          From
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="rounded-md border border-line px-3 py-2 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-sm text-navy">
          To
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="rounded-md border border-line px-3 py-2 text-sm" />
        </label>
      </div>

      {loading && <p className="text-navy/60">Loading…</p>}

      {result && (
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line text-navy/60">
              <th className="py-2">Date</th>
              <th className="py-2">Patient</th>
              <th className="py-2">Doctor</th>
              <th className="py-2">Status</th>
              <th className="py-2">Reception charges</th>
              <th className="py-2">Medicine total</th>
              <th className="py-2">Grand total</th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((v) => (
              <tr key={v.id} className="border-b border-line/60">
                <td className="py-2">{new Date(v.createdAt).toLocaleString()}</td>
                <td className="py-2">
                  {v.patientName} <span className="text-navy/50">({v.patientCode})</span>
                </td>
                <td className="py-2">{doctorName(v.doctorId)}</td>
                <td className="py-2 capitalize">{v.status.replace("_", " ")}</td>
                <VisitTotalsCells visit={v} />
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <AdminWalkinBillsSection />
    </div>
  );
}
