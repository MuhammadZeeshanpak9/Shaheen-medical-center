"use client";

import { useCallback, useEffect, useRef } from "react";
import { useParams } from "next/navigation";
import Image from "next/image";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import type { Result } from "@/lib/data/contract";

export default function PrescriptionPrintPage() {
  const { visitId } = useParams<{ visitId: string }>();

  const fetchData = useCallback(async () => {
    const visitRes = await data.getVisit(visitId);
    if (!visitRes.ok) return visitRes as Result<never>;
    const patientRes = await data.getPatient(visitRes.data.patientId);
    if (!patientRes.ok) return patientRes as Result<never>;
    const [symptomsRes, diagnosesRes, testsRes, doctorsRes] = await Promise.all([
      data.getSymptoms(),
      data.getDiagnoses(),
      data.getTests(),
      data.getActiveDoctors(),
    ]);
    return {
      ok: true as const,
      data: {
        visit: visitRes.data,
        patient: patientRes.data,
        symptoms: symptomsRes.ok ? symptomsRes.data : [],
        diagnoses: diagnosesRes.ok ? diagnosesRes.data : [],
        tests: testsRes.ok ? testsRes.data : [],
        doctors: doctorsRes.ok ? doctorsRes.data : [],
      },
    };
  }, [visitId]);

  const { data: result, loading, error } = useContractQuery(fetchData, undefined);

  // Auto-print exactly once per page load. useContractQuery polls every ~10s
  // and hands back a fresh object reference each time even when nothing
  // changed, so without this guard the print dialog kept reopening after
  // the user closed it.
  const hasAutoPrinted = useRef(false);
  useEffect(() => {
    if (result && !hasAutoPrinted.current) {
      hasAutoPrinted.current = true;
      const t = setTimeout(() => window.print(), 300);
      return () => clearTimeout(t);
    }
  }, [result]);

  if (loading) return <p className="p-8 text-navy/60">Loading…</p>;
  if (error || !result) return <p className="p-8 text-red-600">{error ?? "Could not load prescription."}</p>;

  const { visit, patient, symptoms, diagnoses, tests, doctors } = result;
  const symptomNames = visit.symptomIds.map((id) => symptoms.find((s) => s.id === id)?.name ?? id);
  const diagnosisNames = visit.diagnosisIds.map((id) => diagnoses.find((d) => d.id === id)?.name ?? id);
  const testNames = visit.testIds.map((id) => tests.find((t) => t.id === id)?.name ?? id);
  const treatingDoctor = doctors.find((d) => d.id === visit.doctorId);

  return (
    <div className="mx-auto max-w-[210mm] bg-white p-10 text-black print:p-6">
      {/* Clinic letterhead — matches the printed letterhead stationery exactly */}
      <div className="mb-4 flex items-center justify-between border-b-4 border-black pb-3">
        <div className="w-24 flex-shrink-0">
          <Image src="/images/logo-square.png" alt="Shaheen Medical Center" width={96} height={96} className="h-20 w-20 object-contain" />
        </div>
        <div className="flex-1 text-center">
          <h1 className="font-display text-3xl font-bold tracking-wide">SHAHEEN MEDICAL CENTER</h1>
        </div>
        <div className="w-24 flex-shrink-0" />
      </div>

      <div className="mb-4 flex items-start justify-between border-b border-black pb-3 text-xs leading-snug">
        <div>
          <p className="font-bold">DR UMER BIN KHATAB ABBASI</p>
          <p>M.B.B.S (Gold Medalist), R.M.P, FCPS</p>
          <p>Med. Registrar Holy Family Hospital</p>
          <p>Rawalpindi</p>
        </div>
        <div className="text-center">
          <p className="font-semibold">For Appointment</p>
          <p>051-2158025</p>
          <p>0333-9814850</p>
        </div>
        <div className="text-right">
          <p className="font-bold">DR MADIHA UMER ABBASI</p>
          <p>M.B.B.S (Gold Medalist), R.M.P, Family</p>
          <p>Physician, Ex. General Physician</p>
          <p>Holy Family Hospital Rawalpindi</p>
        </div>
      </div>

      <div className="mb-4 flex justify-between text-sm">
        <p>
          <strong>Name:</strong> {patient.fullName} ({patient.patientCode})
        </p>
        <p>
          <strong>Gender:</strong> {"gender" in patient && patient.gender ? patient.gender : "—"}
        </p>
        <p>
          <strong>Age:</strong> {"age" in patient && patient.age !== undefined ? patient.age : "—"}
        </p>
        <p>
          <strong>Date:</strong> {new Date(visit.createdAt).toLocaleDateString()}
        </p>
      </div>
      {treatingDoctor && (
        <p className="mb-4 text-xs text-black/70">
          Seen by: Dr. {treatingDoctor.fullName}
          {treatingDoctor.designation ? `, ${treatingDoctor.designation}` : ""}
        </p>
      )}

      <div className="grid grid-cols-[1fr_2fr] gap-4">
        <div className="text-sm">
          <p className="font-bold">P/C</p>
          {symptomNames.length > 0 && <p className="mt-1">{symptomNames.join(", ")}</p>}
          {diagnosisNames.length > 0 && (
            <>
              <p className="mt-3 font-bold">Diagnosis</p>
              <p className="mt-1">{diagnosisNames.join(", ")}</p>
            </>
          )}
          {visit.vitals && Object.keys(visit.vitals).length > 0 && (
            <>
              <p className="mt-3 font-bold">Vitals</p>
              <p className="mt-1">{Object.entries(visit.vitals).map(([k, v]) => `${k}: ${v}`).join(", ")}</p>
            </>
          )}
          {testNames.length > 0 && (
            <>
              <p className="mt-3 font-bold">Tests advised</p>
              <p className="mt-1">{testNames.join(", ")}</p>
            </>
          )}
        </div>

        <div className="min-h-[260px] border-l border-black/20 pl-4 text-sm">
          <p className="mb-2 text-xl font-bold italic">Rx.:</p>
          {visit.medicines.length > 0 ? (
            <ol className="list-decimal space-y-2 pl-5">
              {visit.medicines.map((m) => (
                <li key={m.id}>
                  <span className="font-semibold">{m.medicineName}</span>
                  <span className="ml-2 text-black/70">
                    — {m.quantity} {m.isPack ? "pack(s)" : "unit(s)"}
                  </span>
                  {m.instructions && <div className="text-black/80" dir="rtl">{m.instructions}</div>}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-black/40">—</p>
          )}
        </div>
      </div>

      <div className="mt-16 flex justify-end">
        <div className="text-center text-sm">
          <div className="mb-1 h-10 w-48 border-b border-black" />
          Doctor&apos;s Signature
        </div>
      </div>

      <div className="mt-10 border-t border-black pt-2 text-center text-[11px]">
        <p className="mb-1 text-left font-semibold">NOT VALID FOR COURT</p>
        <p className="italic">Main VIP Road Near Jamia Masjid Inayat Ullah Ghouri Town VIP Phase Islamabad</p>
      </div>

      <button onClick={() => window.print()} className="mt-8 rounded-md bg-blue px-4 py-2 text-sm font-semibold text-white print:hidden">
        Print prescription
      </button>
    </div>
  );
}
