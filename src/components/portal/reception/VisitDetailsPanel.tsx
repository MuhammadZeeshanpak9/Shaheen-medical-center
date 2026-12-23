"use client";

import { useCallback, useMemo } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useAllDoctors } from "@/lib/data/hooks";

/**
 * Addendum 23, Stage 3.4: reception's "Visit details" panel — doctor's name,
 * vitals, symptoms, diagnoses, tests, medicines (quantity/unit/instructions)
 * for a given visit, but explicitly NO medicine prices anywhere here (the
 * prescription print link is offered separately so reception can still
 * reach/print the doctor's work). Pharmacy's own views are unaffected —
 * this is purely additive for reception.
 *
 * RLS note: visit_symptoms_select/visit_diagnoses_select/visit_tests_select
 * (migration 0011) only require the parent visit to be readable at all, with
 * no role restriction of their own, and visits_select_reception_admin already
 * grants reception a full row (including the `vitals` column) — so every
 * read this panel needs is already permitted; no gap found, no new RPC/view
 * needed (confirmed by reading 0011 directly, not assumed from the matrix).
 */
export default function VisitDetailsPanel({ visitId }: { visitId: string }) {
  const fetchVisit = useCallback(() => data.getVisit(visitId), [visitId]);
  const { data: visit, loading, error } = useContractQuery(fetchVisit, { queryKey: visitId });
  const { data: symptoms } = useContractQuery(() => data.getSymptoms(), undefined);
  const { data: diagnoses } = useContractQuery(() => data.getDiagnoses(), undefined);
  // Addendum 27: reception must never see a test's price — getTestsForOrdering()
  // never requests price_per_test, unlike getTests().
  const { data: tests } = useContractQuery(() => data.getTestsForOrdering(), undefined);
  const { data: doctors } = useAllDoctors();

  const symptomNames = useMemo(
    () => (visit ? visit.symptomIds.map((id) => symptoms?.find((s) => s.id === id)?.name ?? id) : []),
    [visit, symptoms],
  );
  const diagnosisNames = useMemo(
    () => (visit ? visit.diagnosisIds.map((id) => diagnoses?.find((d) => d.id === id)?.name ?? id) : []),
    [visit, diagnoses],
  );
  const testNames = useMemo(() => (visit ? visit.testIds.map((id) => tests?.find((t) => t.id === id)?.name ?? id) : []), [visit, tests]);

  if (loading) return <p className="text-navy/60">Loading visit details…</p>;
  if (error || !visit) return <p className="text-red-600">{error ?? "Visit not found."}</p>;

  const doctorName = doctors?.find((d) => d.id === visit.doctorId)?.fullName ?? "—";

  return (
    <div className="flex flex-col gap-4 rounded-md border border-line bg-white p-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-navy">Visit details</h3>
        {(visit.status === "prescribed" || visit.status === "dispensed") && (
          <a href={`/portal/print/prescription/${visit.id}`} target="_blank" rel="noreferrer" className="text-sm text-blue underline">
            Print prescription
          </a>
        )}
      </div>

      <div>
        <span className="text-xs font-medium uppercase text-navy/50">Doctor</span>
        <p className="text-sm text-navy">{doctorName}</p>
      </div>

      {visit.vitals && Object.keys(visit.vitals).length > 0 && (
        <div>
          <span className="text-xs font-medium uppercase text-navy/50">Vitals</span>
          <ul className="text-sm text-navy">
            {Object.entries(visit.vitals).map(([key, value]) => (
              <li key={key}>
                {key}: {value}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <span className="text-xs font-medium uppercase text-navy/50">Symptoms</span>
        <p className="text-sm text-navy">{symptomNames.length > 0 ? symptomNames.join(", ") : "—"}</p>
      </div>

      <div>
        <span className="text-xs font-medium uppercase text-navy/50">Diagnoses</span>
        <p className="text-sm text-navy">{diagnosisNames.length > 0 ? diagnosisNames.join(", ") : "—"}</p>
      </div>

      <div>
        <span className="text-xs font-medium uppercase text-navy/50">Tests</span>
        <p className="text-sm text-navy">{testNames.length > 0 ? testNames.join(", ") : "—"}</p>
      </div>

      <div>
        <span className="text-xs font-medium uppercase text-navy/50">Medicines</span>
        {visit.medicines.length === 0 ? (
          <p className="text-sm text-navy/60">None prescribed.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm text-navy">
            {visit.medicines.map((m) => (
              <li key={m.id}>
                {m.medicineName} — {m.quantity} {m.isPack ? "pack" : "unit"}
                {m.quantity !== 1 ? "s" : ""}
                {m.instructions && <span className="text-navy/60"> ({m.instructions})</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
