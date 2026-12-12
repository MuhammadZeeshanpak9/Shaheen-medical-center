"use client";

import { useState } from "react";
import { data } from "@/lib/data";
import { useActiveDoctors, useSettings } from "@/lib/data/hooks";
import PortalButton from "@/components/portal/PortalButton";
import OpenVisitConflict, { type OpenVisitDetails } from "@/components/portal/OpenVisitConflict";
import type { Patient, PharmacyPatientView, Visit } from "@/lib/data/contract";

export default function NewVisitForPatient({
  patient,
  onCreated,
  onOpenExisting,
}: {
  patient: Patient | PharmacyPatientView;
  onCreated: (visit: Visit) => void;
  onOpenExisting: (visitId: string) => void;
}) {
  const { data: doctors } = useActiveDoctors();
  const { data: settings } = useSettings();
  const [doctorId, setDoctorId] = useState("");
  const [fee, setFee] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<OpenVisitDetails | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleCreate() {
    if (!doctorId) {
      setError("Select a doctor.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setConflict(null);
    const res = await data.createVisitForPatient(patient.id, doctorId, fee);
    setSubmitting(false);
    if (!res.ok) {
      if (res.code === "OPEN_VISIT_EXISTS") {
        setConflict(res.details as OpenVisitDetails);
      } else {
        setError(res.message);
      }
      return;
    }
    onCreated(res.data);
  }

  function handleOpenExisting() {
    if (conflict) onOpenExisting(conflict.visitId);
  }

  async function handleCancelExisting(reason: string) {
    if (!conflict) return;
    await data.cancelVisit(conflict.visitId, reason);
    setConflict(null);
    handleCreate();
  }

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <h3 className="mb-3 font-semibold text-navy">
        New visit for {patient.fullName} ({patient.patientCode})
      </h3>
      <div className="flex flex-wrap items-end gap-3">
        <select value={doctorId} onChange={(e) => setDoctorId(e.target.value)} className="rounded-md border border-line px-3 py-2 text-sm">
          <option value="">Select doctor…</option>
          {doctors?.map((d) => (
            <option key={d.id} value={d.id}>
              {d.fullName} {d.designation ? `— ${d.designation}` : ""}
            </option>
          ))}
        </select>
        <input
          type="number"
          min="0"
          step="0.01"
          value={fee}
          onChange={(e) => setFee(Number(e.target.value))}
          placeholder="Consultation fee"
          className="w-40 rounded-md border border-line px-3 py-2 text-sm"
        />
        <PortalButton onClick={handleCreate} disabled={submitting}>
          {submitting ? "Creating…" : "Create visit"}
        </PortalButton>
      </div>
      {settings?.defaultConsultationFee === 0 && fee === 0 && (
        <p className="mt-1 text-xs text-amber-700">Set the default fee in Admin &gt; Settings.</p>
      )}
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {conflict && (
        <div className="mt-3">
          <OpenVisitConflict
            details={conflict}
            onOpenVisit={handleOpenExisting}
            onCancelVisit={() => {
              const reason = prompt("Reason for cancelling the existing visit:");
              if (reason) handleCancelExisting(reason);
            }}
            onDismiss={() => setConflict(null)}
          />
        </div>
      )}
    </div>
  );
}
