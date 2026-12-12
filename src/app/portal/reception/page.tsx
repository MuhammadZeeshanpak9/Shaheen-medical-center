"use client";

import { useState } from "react";
import PatientSearchBox from "@/components/portal/PatientSearchBox";
import NewPatientForm from "@/components/portal/reception/NewPatientForm";
import NewVisitForPatient from "@/components/portal/reception/NewVisitForPatient";
import PatientDetail from "@/components/portal/reception/PatientDetail";
import TodayVisitsList from "@/components/portal/reception/TodayVisitsList";
import ChargesPendingList from "@/components/portal/reception/ChargesPendingList";
import ChargesEditor from "@/components/portal/reception/ChargesEditor";
import type { Patient, PharmacyPatientView } from "@/lib/data/contract";

type Tab = "search" | "new-patient" | "today" | "charges";

export default function ReceptionPage() {
  const [tab, setTab] = useState<Tab>("today");
  const [selectedPatient, setSelectedPatient] = useState<Patient | PharmacyPatientView | null>(null);
  const [selectedChargesVisitId, setSelectedChargesVisitId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-4 flex gap-2 border-b border-line">
        {(["today", "charges", "search", "new-patient"] as Tab[]).map((t) => (
          <button
            key={t}
            onClick={() => {
              setTab(t);
              setSelectedPatient(null);
              setSelectedChargesVisitId(null);
            }}
            className={`px-3 py-2 text-sm font-medium ${tab === t ? "border-b-2 border-blue text-navy" : "text-navy/50"}`}
          >
            {t === "today" ? "Today's visits" : t === "charges" ? "Charges pending" : t === "search" ? "Find patient" : "New patient"}
          </button>
        ))}
      </div>

      {notice && <p className="mb-4 rounded-md bg-green-50 p-3 text-sm text-green-800">{notice}</p>}

      {tab === "today" && <TodayVisitsList />}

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
    </div>
  );
}
