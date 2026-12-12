"use client";

import { useCallback, useEffect, useState } from "react";
import { data } from "@/lib/data";
import type { Visit } from "@/lib/data/contract";
import TypeaheadMultiSelect, { type SelectedItem } from "@/components/portal/TypeaheadMultiSelect";
import MedicinesTable, { type MedicineLineDraft } from "@/components/portal/doctor/MedicinesTable";
import VitalsForm from "@/components/portal/doctor/VitalsForm";
import SavedIndicator, { type SaveState } from "@/components/portal/SavedIndicator";
import PortalButton from "@/components/portal/PortalButton";
import VisitSummary from "@/components/portal/VisitSummary";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";

function toSelectedItems(ids: string[], source: Array<{ id: string; name: string }>): SelectedItem[] {
  return ids.map((id) => {
    const match = source.find((s) => s.id === id);
    return { id, label: match?.name ?? id };
  });
}

export default function ConsultationForm({ visit, onFinished, onReopened }: { visit: Visit; onFinished: () => void; onReopened: () => void }) {
  const { data: symptoms } = useContractQuery(() => data.getSymptoms(), undefined);
  const { data: diagnoses } = useContractQuery(() => data.getDiagnoses(), undefined);
  const { data: tests } = useContractQuery(() => data.getTests(), undefined);
  const { data: medicinesList } = useContractQuery(() => data.getMedicinesList({ pageSize: 1000 }), undefined);

  const [vitals, setVitals] = useState<Record<string, number>>(visit.vitals ?? {});
  const [selectedSymptoms, setSelectedSymptoms] = useState<SelectedItem[]>([]);
  const [selectedDiagnoses, setSelectedDiagnoses] = useState<SelectedItem[]>([]);
  const [selectedTests, setSelectedTests] = useState<SelectedItem[]>([]);
  const [medicineLines, setMedicineLines] = useState<MedicineLineDraft[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [finishing, setFinishing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const fetchHistory = useCallback(() => data.getPatientVisitHistory(visit.patientId, { pageSize: 20 }), [visit.patientId]);
  const { data: history } = useContractQuery(fetchHistory, undefined);
  const previousVisits = history?.items.filter((v) => v.id !== visit.id) ?? [];

  useEffect(() => {
    if (symptoms) setSelectedSymptoms(toSelectedItems(visit.symptomIds, symptoms));
    if (diagnoses) setSelectedDiagnoses(toSelectedItems(visit.diagnosisIds, diagnoses));
    if (tests) setSelectedTests(toSelectedItems(visit.testIds, tests));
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visit.id, symptoms, diagnoses, tests]);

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
      alert(res.message);
      return;
    }
    onFinished();
  }

  async function handleReopen() {
    const res = await data.reopenVisit(visit.id);
    if (!res.ok) {
      alert(res.message);
      return;
    }
    onReopened();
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

      <VitalsForm vitals={vitals} onBlurSave={handleVitalsBlur} />

      {symptoms && <TypeaheadMultiSelect label="Symptoms" items={symptoms} selected={selectedSymptoms} onChange={handleSymptomsChange} />}
      {diagnoses && <TypeaheadMultiSelect label="Diagnoses" items={diagnoses} selected={selectedDiagnoses} onChange={handleDiagnosesChange} />}
      {tests && <TypeaheadMultiSelect label="Tests" items={tests} selected={selectedTests} onChange={handleTestsChange} allowOther={false} />}
      {medicinesList && <MedicinesTable medicines={medicinesList.items} lines={medicineLines} onChange={handleMedicinesChange} />}

      <div className="flex items-center gap-3">
        <PortalButton onClick={handleFinish} disabled={finishing || saveState === "offline" || isLocked}>
          {finishing ? "Finishing…" : "Finish (Ctrl+Enter)"}
        </PortalButton>
        {visit.status === "prescribed" && <PortalButton variant="secondary" onClick={handleReopen}>Reopen</PortalButton>}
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
    </div>
  );
}
