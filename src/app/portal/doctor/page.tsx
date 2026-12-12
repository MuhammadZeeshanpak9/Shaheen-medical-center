"use client";

import { useCallback, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useCurrentUser } from "@/lib/data/hooks";
import DoctorQueue from "@/components/portal/doctor/DoctorQueue";
import ConsultationForm from "@/components/portal/doctor/ConsultationForm";
import PortalButton from "@/components/portal/PortalButton";
import type { Visit } from "@/lib/data/contract";

export default function DoctorPage() {
  const { data: user } = useCurrentUser();
  const [activeVisit, setActiveVisit] = useState<Visit | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastFinishedVisitId, setLastFinishedVisitId] = useState<string | null>(null);

  const fetchPatient = useCallback(() => (activeVisit ? data.getPatient(activeVisit.patientId) : Promise.resolve({ ok: true as const, data: null })), [activeVisit]);
  const { data: patient } = useContractQuery(fetchPatient, undefined);

  async function handleSelectVisit(visit: Visit) {
    if (visit.status === "waiting") {
      const res = await data.startConsultation(visit.id);
      if (!res.ok) {
        alert(res.message);
        return;
      }
      setActiveVisit(res.data);
    } else {
      setActiveVisit(visit);
    }
  }

  if (!user) return null;

  return (
    <div className="mx-auto flex max-w-6xl gap-6">
      <aside className="w-64 shrink-0">
        <h2 className="mb-2 font-semibold text-navy">Queue</h2>
        <DoctorQueue doctorId={user.id} onSelect={handleSelectVisit} activeVisitId={activeVisit?.id} />
      </aside>

      <section className="flex-1">
        {notice && (
          <div className="mb-4 flex items-center justify-between rounded-md bg-green-50 p-3 text-sm text-green-800">
            <span>{notice}</span>
            {lastFinishedVisitId && (
              <PortalButton variant="secondary" onClick={() => window.open(`/portal/print/prescription/${lastFinishedVisitId}`, "_blank")}>
                Print prescription
              </PortalButton>
            )}
          </div>
        )}

        {!activeVisit && <p className="text-navy/60">Select a patient from the queue to begin.</p>}

        {activeVisit && patient && (
          <div className="flex flex-col gap-4">
            <div className="rounded-md border border-line bg-white p-4">
              <h3 className="font-semibold text-navy">{patient.fullName}</h3>
              <p className="text-sm text-navy/60">{patient.patientCode}</p>
              {"age" in patient && patient.age !== undefined && <p className="text-sm text-navy/60">Age: {patient.age}</p>}
              {"gender" in patient && patient.gender && <p className="text-sm text-navy/60 capitalize">{patient.gender}</p>}
            </div>

            <ConsultationForm
              visit={activeVisit}
              onFinished={() => {
                setNotice("Visit finished — prescription ready to print.");
                setLastFinishedVisitId(activeVisit.id);
                window.open(`/portal/print/prescription/${activeVisit.id}`, "_blank");
                setActiveVisit(null);
              }}
              onReopened={() => {
                setNotice("Visit reopened.");
              }}
            />
          </div>
        )}
      </section>
    </div>
  );
}
