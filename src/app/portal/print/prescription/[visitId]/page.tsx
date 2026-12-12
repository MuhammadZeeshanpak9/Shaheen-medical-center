"use client";

import { useCallback, useEffect } from "react";
import { useParams } from "next/navigation";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useSettings } from "@/lib/data/hooks";
import type { Result } from "@/lib/data/contract";

export default function PrescriptionPrintPage() {
  const { visitId } = useParams<{ visitId: string }>();
  const { data: settings } = useSettings();

  const fetchData = useCallback(async () => {
    const visitRes = await data.getVisit(visitId);
    if (!visitRes.ok) return visitRes as Result<never>;
    const patientRes = await data.getPatient(visitRes.data.patientId);
    if (!patientRes.ok) return patientRes as Result<never>;
    const [symptomsRes, diagnosesRes, testsRes] = await Promise.all([data.getSymptoms(), data.getDiagnoses(), data.getTests()]);
    return {
      ok: true as const,
      data: {
        visit: visitRes.data,
        patient: patientRes.data,
        symptoms: symptomsRes.ok ? symptomsRes.data : [],
        diagnoses: diagnosesRes.ok ? diagnosesRes.data : [],
        tests: testsRes.ok ? testsRes.data : [],
      },
    };
  }, [visitId]);

  const { data: result, loading, error } = useContractQuery(fetchData, undefined);

  useEffect(() => {
    if (result) {
      const t = setTimeout(() => window.print(), 300);
      return () => clearTimeout(t);
    }
  }, [result]);

  if (loading) return <p className="p-8 text-navy/60">Loading…</p>;
  if (error || !result) return <p className="p-8 text-red-600">{error ?? "Could not load prescription."}</p>;

  const { visit, patient, symptoms, diagnoses, tests } = result;
  const symptomNames = visit.symptomIds.map((id) => symptoms.find((s) => s.id === id)?.name ?? id);
  const diagnosisNames = visit.diagnosisIds.map((id) => diagnoses.find((d) => d.id === id)?.name ?? id);
  const testNames = visit.testIds.map((id) => tests.find((t) => t.id === id)?.name ?? id);

  return (
    <div className="mx-auto max-w-[210mm] bg-white p-10 text-black print:p-6">
      <div className="mb-6 border-b border-black pb-3 text-center">
        <h1 className="text-xl font-bold">{settings?.clinicName}</h1>
        <p className="text-sm">{settings?.clinicAddress}</p>
        <p className="text-sm">{settings?.clinicPhone}</p>
      </div>

      <div className="mb-4 flex justify-between text-sm">
        <div>
          <p>
            <strong>Patient:</strong> {patient.fullName} ({patient.patientCode})
          </p>
          {"age" in patient && patient.age !== undefined && <p>Age: {patient.age}</p>}
          {"gender" in patient && patient.gender && <p className="capitalize">Gender: {patient.gender}</p>}
        </div>
        <p>Date: {new Date(visit.createdAt).toLocaleDateString()}</p>
      </div>

      {visit.vitals && Object.keys(visit.vitals).length > 0 && (
        <div className="mb-4 text-sm">
          <strong>Vitals:</strong> {Object.entries(visit.vitals).map(([k, v]) => `${k}: ${v}`).join(", ")}
        </div>
      )}

      {symptomNames.length > 0 && (
        <div className="mb-3 text-sm">
          <strong>Symptoms:</strong> {symptomNames.join(", ")}
        </div>
      )}

      {diagnosisNames.length > 0 && (
        <div className="mb-3 text-sm">
          <strong>Diagnosis:</strong> {diagnosisNames.join(", ")}
        </div>
      )}

      {visit.medicines.length > 0 && (
        <div className="mb-3">
          <strong className="text-sm">Medicines:</strong>
          <table className="mt-1 w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-black text-left">
                <th className="py-1">Medicine</th>
                <th className="py-1">Qty</th>
                <th className="py-1">Instructions</th>
              </tr>
            </thead>
            <tbody>
              {visit.medicines.map((m) => (
                <tr key={m.id} className="border-b border-black/30">
                  <td className="py-1">{m.medicineName}</td>
                  <td className="py-1">
                    {m.quantity} {m.isPack ? "pack(s)" : "unit(s)"}
                  </td>
                  <td className="py-1">{m.instructions ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {testNames.length > 0 && (
        <div className="mb-3 text-sm">
          <strong>Tests advised:</strong> {testNames.join(", ")}
        </div>
      )}

      <div className="mt-10 flex justify-end">
        <div className="text-center text-sm">
          <div className="mb-1 h-10 border-b border-black" />
          Doctor&apos;s Signature
        </div>
      </div>

      <button onClick={() => window.print()} className="mt-8 rounded-md bg-blue px-4 py-2 text-sm font-semibold text-white print:hidden">
        Print prescription
      </button>
    </div>
  );
}
