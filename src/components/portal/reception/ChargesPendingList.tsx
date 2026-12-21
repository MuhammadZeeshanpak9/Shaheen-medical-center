"use client";

import { useChargesPendingVisits, useAllDoctors, useCurrentUser } from "@/lib/data/hooks";
import VisitStatusBadge from "@/components/portal/VisitStatusBadge";

export default function ChargesPendingList({ onSelect }: { onSelect: (visitId: string) => void }) {
  const { data: currentUser } = useCurrentUser();
  const { data: result, loading } = useChargesPendingVisits(currentUser);
  // Addendum 23, Stage 1.1/Amendment G5: inclusive so a since-deactivated
  // doctor's name still resolves instead of "—".
  const { data: doctors } = useAllDoctors();

  function doctorName(doctorId: string | null) {
    return doctors?.find((d) => d.id === doctorId)?.fullName ?? "—";
  }

  if (loading) return <p className="text-navy/60">Loading…</p>;
  if (!result || result.items.length === 0) return <p className="text-navy/60">No visits waiting on charges.</p>;

  return (
    <table className="w-full text-left text-sm">
      <thead>
        <tr className="border-b border-line text-navy/60">
          <th className="py-2">Prescribed at</th>
          <th className="py-2">Patient</th>
          <th className="py-2">Doctor</th>
          <th className="py-2">Status</th>
          <th className="py-2">Actions</th>
        </tr>
      </thead>
      <tbody>
        {result.items.map((v) => (
          <tr key={v.id} className="border-b border-line/60">
            <td className="py-2">{v.prescribedAt ? new Date(v.prescribedAt).toLocaleTimeString() : "—"}</td>
            <td className="py-2">
              {v.patientName} <span className="text-navy/50">({v.patientCode})</span>
            </td>
            <td className="py-2">{doctorName(v.doctorId)}</td>
            <td className="py-2">
              <VisitStatusBadge
                status={v.status}
                elapsedFromIso={v.prescribedAt ?? v.createdAt}
                createdAtIso={v.createdAt}
                chargesFinalizedAt={v.chargesFinalizedAt}
                dispensedAt={v.dispensedAt}
              />
            </td>
            <td className="py-2">
              <button onClick={() => onSelect(v.id)} className="text-blue underline">
                Review charges
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
