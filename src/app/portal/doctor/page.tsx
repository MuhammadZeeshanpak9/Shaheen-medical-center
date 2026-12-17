"use client";

import { useCallback, useRef, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useCurrentUser } from "@/lib/data/hooks";
import DoctorQueue from "@/components/portal/doctor/DoctorQueue";
import ConsultationForm from "@/components/portal/doctor/ConsultationForm";
import DoctorStatsCard from "@/components/portal/doctor/DoctorStatsCard";
import PortalButton from "@/components/portal/PortalButton";
import type { Visit } from "@/lib/data/contract";

export default function DoctorPage() {
  const { data: user } = useCurrentUser();
  const [activeVisit, setActiveVisit] = useState<Visit | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastFinishedVisitId, setLastFinishedVisitId] = useState<string | null>(null);
  const [pendingVisitId, setPendingVisitId] = useState<string | null>(null);
  // Addendum 19: guards against a double click or a React StrictMode
  // double-invoke sending startConsultation twice for the same visit while
  // the first call is still in flight — the ref (not state) check is
  // synchronous, so it closes the race a state-only guard can't.
  const startingVisitIdRef = useRef<string | null>(null);

  const fetchPatient = useCallback(() => (activeVisit ? data.getPatient(activeVisit.patientId) : Promise.resolve({ ok: true as const, data: null })), [activeVisit]);
  const { data: patient } = useContractQuery(fetchPatient, undefined);

  async function handleSelectVisit(visit: Visit) {
    if (visit.status !== "waiting") {
      setActiveVisit(visit);
      return;
    }
    if (startingVisitIdRef.current === visit.id) return;
    startingVisitIdRef.current = visit.id;
    setPendingVisitId(visit.id);
    try {
      const res = await data.startConsultation(visit.id);
      if (!res.ok) {
        // Defense in depth: a repeat call that still somehow reaches the
        // server as INVALID_TRANSITION might just mean another request
        // already started this visit for us (e.g. a prior click's response
        // was still in flight) — re-read the visit and treat it as "already
        // started" for this doctor instead of showing a raw error.
        if (res.code === "INVALID_TRANSITION") {
          const reread = await data.getVisit(visit.id);
          if (reread.ok && reread.data.status === "in_consultation" && reread.data.doctorId === visit.doctorId) {
            setActiveVisit(reread.data);
            return;
          }
        }
        alert(res.message);
        return;
      }
      setActiveVisit(res.data);
    } finally {
      startingVisitIdRef.current = null;
      setPendingVisitId(null);
    }
  }

  if (!user) return null;

  return (
    <div className="mx-auto flex max-w-6xl gap-6">
      <aside className="w-64 shrink-0">
        <div className="mb-4">
          <DoctorStatsCard />
        </div>
        <h2 className="mb-2 font-semibold text-navy">Queue</h2>
        <DoctorQueue doctorId={user.id} onSelect={handleSelectVisit} activeVisitId={activeVisit?.id} pendingVisitId={pendingVisitId} />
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
              key={activeVisit.id}
              visit={activeVisit}
              onFinished={() => {
                setNotice("Visit finished — sent to pharmacy and reception.");
                setLastFinishedVisitId(activeVisit.id);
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
