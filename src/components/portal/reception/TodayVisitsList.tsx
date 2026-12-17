"use client";

import { useRef, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useActiveDoctors } from "@/lib/data/hooks";
import { canCancel } from "@/lib/visit-status";
import { friendlyErrorMessage } from "@/lib/friendly-error";

export default function TodayVisitsList() {
  const { data: result, loading, refetch } = useContractQuery(() => data.getTodayVisits({ pageSize: 100 }), undefined);
  const { data: doctors } = useActiveDoctors();
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [reassigningId, setReassigningId] = useState<string | null>(null);
  const reassignSubmittingRef = useRef(false);

  async function handleCancel(visitId: string) {
    if (cancellingId) return;
    const reason = prompt("Reason for cancelling this visit:");
    if (!reason) return;
    setCancellingId(visitId);
    try {
      const res = await data.cancelVisit(visitId, reason);
      if (!res.ok) alert(friendlyErrorMessage(res));
      refetch();
    } finally {
      setCancellingId(null);
    }
  }

  async function handleReassign(visitId: string, newDoctorId: string) {
    if (reassignSubmittingRef.current) return;
    if (!confirm("Reassign this visit to the selected doctor?")) return;
    reassignSubmittingRef.current = true;
    try {
      const res = await data.reassignVisit(visitId, newDoctorId);
      if (!res.ok) alert(friendlyErrorMessage(res));
      setReassigningId(null);
      refetch();
    } finally {
      reassignSubmittingRef.current = false;
    }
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
            <td className="flex flex-wrap items-center gap-3 py-2">
              {(v.status === "prescribed" || v.status === "dispensed") && (
                <a href={`/portal/print/prescription/${v.id}`} target="_blank" rel="noreferrer" className="text-blue underline">
                  Print prescription
                </a>
              )}
              {canCancel(v.status) && (
                <button onClick={() => handleCancel(v.id)} disabled={cancellingId === v.id} className="text-red-600 underline disabled:cursor-wait disabled:opacity-60">
                  {cancellingId === v.id ? "Cancelling…" : "Cancel"}
                </button>
              )}
              {v.status === "waiting" &&
                (reassigningId === v.id ? (
                  <select
                    autoFocus
                    defaultValue=""
                    onChange={(e) => {
                      if (e.target.value) handleReassign(v.id, e.target.value);
                    }}
                    onBlur={() => setReassigningId(null)}
                    className="rounded border border-line px-2 py-1 text-xs"
                  >
                    <option value="" disabled>
                      Choose doctor…
                    </option>
                    {doctors
                      ?.filter((d) => d.id !== v.doctorId)
                      .map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.fullName}
                        </option>
                      ))}
                  </select>
                ) : (
                  <button onClick={() => setReassigningId(v.id)} className="text-blue underline">
                    Reassign
                  </button>
                ))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
