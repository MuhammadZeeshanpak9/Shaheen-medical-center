"use client";

import { useMemo, useState } from "react";
import { useCallback } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { formatKarachiDate } from "@/lib/datetime";
import PatientHistoryPanel from "@/components/portal/doctor/PatientHistoryPanel";
import type { DoctorSeenPatient } from "@/lib/data/contract";

/**
 * Addendum 23, Phase 2, Stage 4: a read-only, searchable list of patients
 * this doctor has at least one FINISHED visit with — newest-first. Opening a
 * patient reuses PatientHistoryPanel (and get_patient_history underneath)
 * unmodified for the actual visit history; this tab only owns the list
 * itself. No money/pricing field exists anywhere in DoctorSeenPatient — by
 * construction, not by a later filter.
 */
export default function DoctorSeenPatientsTab() {
  const [search, setSearch] = useState("");
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);

  const fetcher = useCallback(() => data.listDoctorSeenPatients(), []);
  const { data: patients, loading, error } = useContractQuery(fetcher, undefined);

  const filtered = useMemo(() => {
    if (!patients) return [];
    const q = search.trim().toLowerCase();
    if (!q) return patients;
    return patients.filter(
      (p) => p.patientName.toLowerCase().includes(q) || p.patientCode.toLowerCase().includes(q) || p.patientPhoneDisplay.toLowerCase().includes(q),
    );
  }, [patients, search]);

  return (
    <div className="flex flex-col gap-4">
      <h2 className="font-semibold text-navy">Seen patients</h2>
      <input
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search by name, code, or phone"
        className="w-full max-w-sm rounded border border-line px-3 py-1.5 text-sm"
      />

      {error && <p className="text-sm text-red-700">{error}</p>}
      {!error && loading && !patients && <p className="text-sm text-navy/60">Loading…</p>}
      {!error && patients && filtered.length === 0 && <p className="text-sm text-navy/60">No patients found.</p>}

      <div className="flex flex-col divide-y divide-line rounded-md border border-line bg-white">
        {filtered.map((p: DoctorSeenPatient) => (
          <div key={p.patientId} className="flex flex-col gap-1 p-3">
            <button
              type="button"
              onClick={() => setSelectedPatientId(selectedPatientId === p.patientId ? null : p.patientId)}
              className="flex items-center justify-between text-left"
            >
              <span>
                <span className="font-medium text-navy">{p.patientName}</span>{" "}
                <span className="text-sm text-navy/60">
                  ({p.patientCode} · {p.patientPhoneDisplay})
                </span>
              </span>
              <span className="text-xs text-navy/50">
                Last seen {formatKarachiDate(new Date(p.lastVisitAt))} · {p.visitCount} visit{p.visitCount === 1 ? "" : "s"}
              </span>
            </button>
            {selectedPatientId === p.patientId && <PatientHistoryPanel patientId={p.patientId} />}
          </div>
        ))}
      </div>
    </div>
  );
}
