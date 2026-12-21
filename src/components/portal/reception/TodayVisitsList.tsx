"use client";

import { useCallback, useRef, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useActiveDoctors, useAllDoctors } from "@/lib/data/hooks";
import { canCancel } from "@/lib/visit-status";
import { friendlyErrorMessage } from "@/lib/friendly-error";
import PendingBalanceBadge from "@/components/portal/PendingBalanceBadge";
import VisitStatusBadge from "@/components/portal/VisitStatusBadge";
import InlineCancelConfirm from "@/components/portal/InlineCancelConfirm";

export default function TodayVisitsList({ onViewDetails }: { onViewDetails?: (visitId: string) => void }) {
  const { data: result, loading, refetch } = useContractQuery(() => data.getTodayVisits({ pageSize: 100 }), undefined);
  const { data: doctors } = useActiveDoctors();
  // Addendum 23, Stage 1.1/Amendment G5: name lookups must include a
  // since-deactivated doctor so an existing visit's doctor name still
  // resolves instead of showing "—"; the reassign dropdown above stays
  // active-only via `doctors`.
  const { data: allDoctors } = useAllDoctors();
  // Addendum 23, Stage 3.3: inline reason+confirm UI, replacing the browser
  // prompt()/alert() this previously used — see InlineCancelConfirm.
  const [cancellingRowId, setCancellingRowId] = useState<string | null>(null);
  const [cancelSubmittingId, setCancelSubmittingId] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [reassigningId, setReassigningId] = useState<string | null>(null);
  const reassignSubmittingRef = useRef(false);

  async function handleCancel(visitId: string, reason: string) {
    if (cancelSubmittingId) return;
    setCancelSubmittingId(visitId);
    setCancelError(null);
    try {
      const res = await data.cancelVisit(visitId, reason);
      if (!res.ok) {
        setCancelError(friendlyErrorMessage(res));
        return;
      }
      setCancellingRowId(null);
      refetch();
    } finally {
      setCancelSubmittingId(null);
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
    return allDoctors?.find((d) => d.id === doctorId)?.fullName ?? "—";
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
              <div className="flex items-center gap-2">
                <span>
                  {v.patientName} <span className="text-navy/50">({v.patientCode})</span>
                </span>
                <ChargesDueChip patientId={v.patientId} />
              </div>
            </td>
            <td className="py-2">{doctorName(v.doctorId)}</td>
            <td className="py-2">
              <VisitStatusBadge
                status={v.status}
                elapsedFromIso={v.createdAt}
                createdAtIso={v.createdAt}
                chargesFinalizedAt={v.chargesFinalizedAt}
                dispensedAt={v.dispensedAt}
              />
            </td>
            <td className="py-2">{v.consultationFee}</td>
            <td className="flex flex-wrap items-center gap-3 py-2">
              {onViewDetails && (
                <button onClick={() => onViewDetails(v.id)} className="text-blue underline">
                  View details
                </button>
              )}
              {(v.status === "prescribed" || v.status === "dispensed") && (
                <a href={`/portal/print/prescription/${v.id}`} target="_blank" rel="noreferrer" className="text-blue underline">
                  Print prescription
                </a>
              )}
              {canCancel(v.status) &&
                (cancellingRowId === v.id ? (
                  <InlineCancelConfirm
                    submitting={cancelSubmittingId === v.id}
                    error={cancelError}
                    onConfirm={(reason) => handleCancel(v.id, reason)}
                    onCancel={() => {
                      setCancellingRowId(null);
                      setCancelError(null);
                    }}
                  />
                ) : (
                  <button onClick={() => setCancellingRowId(v.id)} className="text-red-600 underline">
                    Cancel
                  </button>
                ))}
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

// Addendum 23, Stage 2.2(a): "Rs X due" chip on any row whose patient has a
// live charges balance > 0 — the figure comes from get_balance via
// PendingBalanceBadge, never re-derived from the visit's own fee field.
function ChargesDueChip({ patientId }: { patientId: string }) {
  const fetchBalance = useCallback(async () => {
    const res = await data.getBalance({ patientId });
    if (!res.ok) return res;
    const charges = res.data.find((r) => r.scope === "charges")?.balance ?? 0;
    return { ok: true as const, data: charges };
  }, [patientId]);
  return <PendingBalanceBadge fetcher={fetchBalance} />;
}
