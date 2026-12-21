"use client";

import { useDoctorQueue } from "@/lib/data/hooks";
import type { Visit } from "@/lib/data/contract";
import VisitStatusBadge from "@/components/portal/VisitStatusBadge";

export default function DoctorQueue({
  doctorId,
  onSelect,
  activeVisitId,
  pendingVisitId,
}: {
  doctorId: string;
  onSelect: (visit: Visit) => void;
  activeVisitId?: string;
  pendingVisitId?: string | null;
}) {
  const { data: visits, loading } = useDoctorQueue(doctorId);

  if (loading) return <p className="text-sm text-navy/60">Loading queue…</p>;
  if (!visits || visits.length === 0) return <p className="text-sm text-navy/60">No patients waiting.</p>;

  return (
    <ul className="flex flex-col gap-1.5">
      {visits.map((v) => (
        <li key={v.id}>
          <button
            onClick={() => onSelect(v)}
            disabled={v.id === pendingVisitId}
            className={`w-full rounded-md border px-3 py-2 text-left text-sm disabled:cursor-wait disabled:opacity-60 ${
              v.id === activeVisitId ? "border-blue bg-sky/40" : "border-line bg-white hover:bg-sky/20"
            }`}
          >
            <span className="font-medium text-navy">
              {v.patientName} ({v.patientCode})
            </span>
            <br />
            <VisitStatusBadge
              status={v.status}
              elapsedFromIso={v.createdAt}
              createdAtIso={v.createdAt}
              chargesFinalizedAt={v.chargesFinalizedAt}
              dispensedAt={v.dispensedAt}
            />
          </button>
        </li>
      ))}
    </ul>
  );
}
