"use client";

import { useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useActiveDoctors } from "@/lib/data/hooks";
import { canCancel } from "@/lib/visit-status";

export default function TodayVisitsList() {
  const { data: result, loading, refetch } = useContractQuery(() => data.getTodayVisits({ pageSize: 100 }), undefined);
  const { data: doctors } = useActiveDoctors();

  async function handleCancel(visitId: string) {
    const reason = prompt("Reason for cancelling this visit:");
    if (!reason) return;
    const res = await data.cancelVisit(visitId, reason);
    if (!res.ok) alert(res.message);
    refetch();
  }

  function doctorName(doctorId: string | null) {
    return doctors?.find((d) => d.id === doctorId)?.fullName ?? "—";
  }

  if (loading) return <p className="text-navy/60">Loading…</p>;
  if (!result || result.items.length === 0) return <p className="text-navy/60">No visits yet today.</p>;

  return (
    <table className="w-full text-left text-sm">
      <thead>
        <tr className="border-b border-line text-navy/60">
          <th className="py-2">Time</th>
          <th className="py-2">Patient</th>
          <th className="py-2">Doctor</th>
          <th className="py-2">Status</th>
          <th className="py-2">Fee</th>
          <th className="py-2">Actions</th>
        </tr>
      </thead>
      <tbody>
        {result.items.map((v) => (
          <tr key={v.id} className="border-b border-line/60">
            <td className="py-2">{new Date(v.createdAt).toLocaleTimeString()}</td>
            <td className="py-2">
              {v.patientName} <span className="text-navy/50">({v.patientCode})</span>
            </td>
            <td className="py-2">{doctorName(v.doctorId)}</td>
            <td className="py-2 capitalize">{v.status.replace("_", " ")}</td>
            <td className="py-2">{v.consultationFee}</td>
            <td className="flex gap-3 py-2">
              {(v.status === "prescribed" || v.status === "dispensed") && (
                <a href={`/portal/print/prescription/${v.id}`} target="_blank" rel="noreferrer" className="text-blue underline">
                  Print prescription
                </a>
              )}
              {canCancel(v.status) && (
                <button onClick={() => handleCancel(v.id)} className="text-red-600 underline">
                  Cancel
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
