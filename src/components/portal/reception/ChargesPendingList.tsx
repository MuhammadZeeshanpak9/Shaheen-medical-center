"use client";

import { useChargesPendingVisits, useActiveDoctors, useCurrentUser } from "@/lib/data/hooks";

export default function ChargesPendingList({ onSelect }: { onSelect: (visitId: string) => void }) {
  const { data: currentUser } = useCurrentUser();
  const { data: result, loading } = useChargesPendingVisits(currentUser);
  const { data: doctors } = useActiveDoctors();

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
