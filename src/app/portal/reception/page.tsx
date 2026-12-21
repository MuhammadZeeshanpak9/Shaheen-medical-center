"use client";

import { useCallback, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import PatientSearchBox from "@/components/portal/PatientSearchBox";
import NewPatientForm from "@/components/portal/reception/NewPatientForm";
import NewVisitForPatient from "@/components/portal/reception/NewVisitForPatient";
import PatientDetail from "@/components/portal/reception/PatientDetail";
import TodayVisitsList from "@/components/portal/reception/TodayVisitsList";
import ChargesPendingList from "@/components/portal/reception/ChargesPendingList";
import ChargesEditor from "@/components/portal/reception/ChargesEditor";
import AwaitingPaymentList from "@/components/portal/reception/AwaitingPaymentList";
import VisitDetailsPanel from "@/components/portal/reception/VisitDetailsPanel";
import { useChargesPendingVisits, useCurrentUser } from "@/lib/data/hooks";
import type { Patient, PharmacyPatientView } from "@/lib/data/contract";

// Addendum 23, Stage 3.1 (moved up into Phase 1 alongside Stage 2's new
// Awaiting-payment tab): [New patient][Find patient][Today's visits]
// [Charges pending][Awaiting payment], New patient default.
type Tab = "new-patient" | "search" | "today" | "charges" | "awaiting-payment";
const TABS: { key: Tab; label: string }[] = [
  { key: "new-patient", label: "New patient" },
  { key: "search", label: "Find patient" },
  { key: "today", label: "Today's visits" },
  { key: "charges", label: "Charges pending" },
  { key: "awaiting-payment", label: "Awaiting payment" },
];

export default function ReceptionPage() {
  const [tab, setTab] = useState<Tab>("new-patient");
  const [selectedPatient, setSelectedPatient] = useState<Patient | PharmacyPatientView | null>(null);
  const [selectedChargesVisitId, setSelectedChargesVisitId] = useState<string | null>(null);
  const [viewingDetailsVisitId, setViewingDetailsVisitId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const { data: currentUser } = useCurrentUser();
  const { data: chargesPending } = useChargesPendingVisits(currentUser);
  const fetchAwaiting = useCallback(() => data.listChargesReceivables(), []);
  const { data: awaitingPayment } = useContractQuery(fetchAwaiting, undefined);

  const counts: Partial<Record<Tab, number>> = {
    charges: chargesPending?.items.length,
    "awaiting-payment": awaitingPayment?.length,
  };

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-4 flex gap-2 border-b border-line">
        {TABS.map(({ key: t, label }) => (
          <button
            key={t}
            onClick={() => {
              setTab(t);
              setSelectedPatient(null);
              setSelectedChargesVisitId(null);
            }}
            className={`px-3 py-2 text-sm font-medium ${tab === t ? "border-b-2 border-blue text-navy" : "text-navy/50"}`}
          >
            {label}
            {counts[t] ? ` (${counts[t]})` : ""}
          </button>
        ))}
      </div>

      {notice && <p className="mb-4 rounded-md bg-green-50 p-3 text-sm text-green-800">{notice}</p>}

      {tab === "today" &&
        (viewingDetailsVisitId ? (
          <div className="flex flex-col gap-4">
            <button onClick={() => setViewingDetailsVisitId(null)} className="self-start text-sm text-blue underline">
              ← Back to Today&apos;s visits
            </button>
            <VisitDetailsPanel visitId={viewingDetailsVisitId} />
          </div>
        ) : (
          <TodayVisitsList onViewDetails={setViewingDetailsVisitId} />
        ))}

      {tab === "charges" && (
        <div className="flex flex-col gap-4">
          {selectedChargesVisitId ? (
            <>
              <button onClick={() => setSelectedChargesVisitId(null)} className="self-start text-sm text-blue underline">
                ← Back to list
              </button>
              <ChargesEditor
                visitId={selectedChargesVisitId}
                onFinalized={() => {
                  setNotice("Charges finalized and receipt printed.");
                  setSelectedChargesVisitId(null);
                }}
              />
            </>
          ) : (
            <ChargesPendingList onSelect={setSelectedChargesVisitId} />
          )}
        </div>
      )}

      {tab === "search" && (
        <div className="flex flex-col gap-4">
          <PatientSearchBox onSelect={setSelectedPatient} />
          {selectedPatient && (
            <>
              <PatientDetail patient={selectedPatient} />
              <NewVisitForPatient
                patient={selectedPatient}
                onCreated={() => {
                  setNotice("Visit created.");
                  setSelectedPatient(null);
                  setTab("today");
                }}
                onOpenExisting={() => {
                  setNotice("That visit is already open — see Today's visits.");
                  setSelectedPatient(null);
                  setTab("today");
                }}
              />
            </>
          )}
        </div>
      )}

      {tab === "new-patient" && (
        <NewPatientForm
          onRegistered={() => {
            setNotice("Patient registered and visit created.");
            setTab("today");
          }}
        />
      )}

      {tab === "awaiting-payment" && <AwaitingPaymentList />}
    </div>
  );
}
