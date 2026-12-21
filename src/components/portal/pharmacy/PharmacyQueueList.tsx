"use client";

import { usePharmacyQueue } from "@/lib/data/hooks";
import type { UserProfile, Visit } from "@/lib/data/contract";
import { displayPkPhone } from "@/lib/phone";
import VisitStatusBadge from "@/components/portal/VisitStatusBadge";

export default function PharmacyQueueList({
  currentUser,
  onSelect,
  activeVisitId,
}: {
  currentUser: UserProfile | null;
  onSelect: (visit: Visit) => void;
  activeVisitId?: string;
}) {
  const { data: visits, loading } = usePharmacyQueue(currentUser);

  if (loading) return <p className="text-sm text-navy/60">Loading…</p>;
  if (!visits || visits.length === 0) return <p className="text-sm text-navy/60">No prescriptions waiting.</p>;

  return (
    <ul className="flex flex-col gap-1.5">
      {visits.map((v) => (
        <li key={v.id}>
          <button
            onClick={() => onSelect(v)}
            className={`w-full rounded-md border px-3 py-2 text-left text-sm ${
              v.id === activeVisitId ? "border-blue bg-sky/40" : "border-line bg-white hover:bg-sky/20"
            }`}
          >
            <span className="font-medium text-navy">
              {v.patientName} ({v.patientCode})
            </span>
            {v.patientPhone && <span className="text-navy/60"> · {displayPkPhone(v.patientPhone)}</span>}
            <br />
            <VisitStatusBadge
              status={v.status}
              elapsedFromIso={v.prescribedAt ?? v.createdAt}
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
