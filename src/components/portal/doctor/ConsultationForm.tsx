"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { data } from "@/lib/data";
import type { Visit } from "@/lib/data/contract";
import TypeaheadMultiSelect, { type SelectedItem } from "@/components/portal/TypeaheadMultiSelect";
import MedicinesTable, { type MedicineLineDraft } from "@/components/portal/doctor/MedicinesTable";
import VitalsForm from "@/components/portal/doctor/VitalsForm";
import SavedIndicator, { type SaveState } from "@/components/portal/SavedIndicator";
import PortalButton from "@/components/portal/PortalButton";
import VisitSummary from "@/components/portal/VisitSummary";
import PatientHistoryPanel from "@/components/portal/doctor/PatientHistoryPanel";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { friendlyErrorMessage } from "@/lib/friendly-error";

function toSelectedItems(ids: string[], source: Array<{ id: string; name: string }>): SelectedItem[] {
  return ids.map((id) => {
    const match = source.find((s) => s.id === id);
    return { id, label: match?.name ?? id };
  });
}

export default function ConsultationForm({ visit, onFinished, onReopened }: { visit: Visit; onFinished: () => void; onReopened: () => void }) {
  const { data: symptoms } = useContractQuery(() => data.getSymptoms(), undefined);
  const { data: diagnoses } = useContractQuery(() => data.getDiagnoses(), undefined);
  // Addendum 27: tests are billed at pharmacy, never at reception — the
  // doctor must never see a test's price, so this uses getTestsForOrdering()
  // (no price_per_test in the network response) instead of getTests().
  const { data: tests } = useContractQuery(() => data.getTestsForOrdering(), undefined);
  const { data: medicinesList } = useContractQuery(() => data.getMedicinesList({ pageSize: 1000 }), undefined);

  const [vitals, setVitals] = useState<Record<string, number>>(visit.vitals ?? {});
  const [selectedSymptoms, setSelectedSymptoms] = useState<SelectedItem[]>([]);
  const [selectedDiagnoses, setSelectedDiagnoses] = useState<SelectedItem[]>([]);
  const [selectedTests, setSelectedTests] = useState<SelectedItem[]>([]);
  const [medicineLines, setMedicineLines] = useState<MedicineLineDraft[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [finishing, setFinishing] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const fetchHistory = useCallback(() => data.getPatientVisitHistory(visit.patientId, { pageSize: 20 }), [visit.patientId]);
  const { data: history } = useContractQuery(fetchHistory, undefined);
  const previousVisits = history?.items.filter((v) => v.id !== visit.id) ?? [];

  // Addendum 22, item 1 + Addendum 18, item 6: seed the editable form state
  // from `visit` exactly once per visit.id. `symptoms`/`diagnoses`/`tests`
  // are separately polled lookup lists (new array identity every ~10s from
  // useContractQuery) — the effect must wait for them to be available on
  // first load, but must NOT re-seed every time one of them merely refreshes
  // with a new identity, since that would silently wipe the doctor's
  // in-progress selections back to the visit's original values. A ref
  // latches "seeded for this visit.id" so arrival of the lookup lists can be
  // awaited without re-triggering.
  //
  // Addendum 18 fix: the three TypeaheadMultiSelects used to each gate
  // independently on their OWN list having loaded (`{symptoms && <.../>}`),
  // not on the seed having completed — so a real window existed where e.g.
  // `symptoms` had loaded (rendering Symptoms, editable) while `diagnoses`/
  // `tests` hadn't, letting a doctor click a symptom that the seed effect
  // would later silently discard once all three finally arrived and it
  // seeded unconditionally. `seededVisitId` is a state mirror of the ref
  // (the ref alone can't drive a render) so the whole editable block below
  // can gate on "seeded for THIS visit" as a single flag, not on each list's
  // own independent truthiness.
  const seededForVisitIdRef = useRef<string | null>(null);
  const [seededVisitId, setSeededVisitId] = useState<string | null>(null);
  useEffect(() => {
    if (seededForVisitIdRef.current === visit.id) return;
    if (!symptoms || !diagnoses || !tests) return; // wait for lookups to load once
    seededForVisitIdRef.current = visit.id;
    setSelectedSymptoms(toSelectedItems(visit.symptomIds, symptoms));
    setSelectedDiagnoses(toSelectedItems(visit.diagnosisIds, diagnoses));
    setSelectedTests(toSelectedItems(visit.testIds, tests));
    setMedicineLines(
      visit.medicines.map((m) => ({
        medicineId: m.medicineId,
        customText: m.customText,
        label: m.medicineName,
        quantity: m.quantity,
        isPack: m.isPack,
        instructions: m.instructions,
      })),
    );
    setSeededVisitId(visit.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visit.id, symptoms, diagnoses, tests]);

  const isSeeded = seededVisitId === visit.id;

  async function autosave(partial: Parameters<typeof data.autosaveVisitDraft>[1]) {
    setSaveState("saving");
    const res = await data.autosaveVisitDraft(visit.id, partial);
    if (!res.ok) {
      setSaveState("retrying");
      const retry = await data.autosaveVisitDraft(visit.id, partial);
      setSaveState(retry.ok ? "saved" : "offline");
      return;
    }
    setSaveState("saved");
  }

  function medicinesPayload() {
    return medicineLines.map((l) => ({ medicineId: l.medicineId, customText: l.customText, quantity: l.quantity, isPack: l.isPack, instructions: l.instructions }));
  }

  async function handleVitalsBlur(next: Record<string, number>) {
    setVitals(next);
    autosave({ vitals: next });
  }

  function handleSymptomsChange(next: SelectedItem[]) {
    setSelectedSymptoms(next);
    autosave({ symptomIds: next.map((s) => s.id).filter((id): id is string => id !== null) });
  }

  function handleDiagnosesChange(next: SelectedItem[]) {
    setSelectedDiagnoses(next);
    autosave({ diagnosisIds: next.map((s) => s.id).filter((id): id is string => id !== null) });
  }

  function handleTestsChange(next: SelectedItem[]) {
    setSelectedTests(next);
    autosave({ testIds: next.map((s) => s.id).filter((id): id is string => id !== null) });
  }

  function handleMedicinesChange(next: MedicineLineDraft[]) {
    setMedicineLines(next);
    autosave({ medicines: next.map((l) => ({ medicineId: l.medicineId, customText: l.customText, quantity: l.quantity, isPack: l.isPack, instructions: l.instructions })) });
  }

  async function handleFinish() {
    setFinishing(true);
    const res = await data.finishVisit(visit.id, {
      vitals,
      symptomIds: selectedSymptoms.map((s) => s.id).filter((id): id is string => id !== null),
      diagnosisIds: selectedDiagnoses.map((s) => s.id).filter((id): id is string => id !== null),
      testIds: selectedTests.map((s) => s.id).filter((id): id is string => id !== null),
      medicines: medicinesPayload(),
    });
    setFinishing(false);
    if (!res.ok) {
      alert(friendlyErrorMessage(res));
      return;
    }
    onFinished();
  }

  async function handleReopen() {
    if (reopening) return;
    setReopening(true);
    try {
      const res = await data.reopenVisit(visit.id);
      if (!res.ok) {
        alert(friendlyErrorMessage(res));
        return;
      }
      onReopened();
    } finally {
      setReopening(false);
    }
  }

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.ctrlKey && e.key === "Enter") handleFinish();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vitals, selectedSymptoms, selectedDiagnoses, selectedTests, medicineLines]);

  const isLocked = visit.status === "prescribed" || visit.status === "dispensed";

  return (
    <div className="flex flex-col gap-4 rounded-md border border-line bg-white p-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-navy">Consultation</h3>
        <SavedIndicator state={saveState} />
      </div>

      {saveState === "offline" && (
        <p className="rounded-md bg-red-50 p-2 text-sm text-red-700">Connection lost — changes are not being saved. Finish is disabled until this resolves.</p>
      )}

      {!isSeeded && <p className="text-sm text-navy/60">Loading…</p>}

      {isSeeded && (
        <>
          <VitalsForm vitals={vitals} onBlurSave={handleVitalsBlur} />
          <TypeaheadMultiSelect label="Symptoms" items={symptoms!} selected={selectedSymptoms} onChange={handleSymptomsChange} />
          <TypeaheadMultiSelect label="Diagnoses" items={diagnoses!} selected={selectedDiagnoses} onChange={handleDiagnosesChange} />
          <TypeaheadMultiSelect label="Tests" items={tests!} selected={selectedTests} onChange={handleTestsChange} allowOther={false} />
          {medicinesList && <MedicinesTable medicines={medicinesList.items} lines={medicineLines} onChange={handleMedicinesChange} />}
        </>
      )}

      <div className="flex items-center gap-3">
        <PortalButton onClick={handleFinish} disabled={!isSeeded || finishing || saveState === "offline" || isLocked}>
          {finishing ? "Finishing…" : "Finish (Ctrl+Enter)"}
        </PortalButton>
        {visit.status === "prescribed" && (
          <PortalButton variant="secondary" onClick={handleReopen} disabled={reopening}>
            {reopening ? "Reopening…" : "Reopen"}
          </PortalButton>
        )}
      </div>

      <button onClick={() => setShowHistory((v) => !v)} className="text-left text-sm text-blue underline">
        {showHistory ? "Hide" : "Show"} previous visits
      </button>
      {showHistory && (
        <div className="flex flex-col gap-2 rounded-md border border-line/60 bg-sky/10 p-3">
          {previousVisits.length === 0 && <p className="text-sm text-navy/60">No previous visits.</p>}
          {previousVisits.map((v) => (
            <details key={v.id} className="rounded-md border border-line/60 bg-white p-2">
              <summary className="cursor-pointer text-sm">
                {new Date(v.createdAt).toLocaleDateString()} — <span className="capitalize">{v.status.replace("_", " ")}</span>
              </summary>
              <div className="mt-2">
                <VisitSummary visit={v} />
              </div>
            </details>
          ))}
        </div>
      )}

      <PatientHistoryPanel patientId={visit.patientId} />
    </div>
  );
}
