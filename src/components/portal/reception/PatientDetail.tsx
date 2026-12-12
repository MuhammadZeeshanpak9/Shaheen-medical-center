"use client";

import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useCallback } from "react";
import VisitSummary from "@/components/portal/VisitSummary";
import type { Patient, PharmacyPatientView } from "@/lib/data/contract";

export default function PatientDetail({ patient }: { patient: Patient | PharmacyPatientView }) {
  const fetchHistory = useCallback(() => data.getPatientVisitHistory(patient.id, { pageSize: 50 }), [patient.id]);
  const { data: history, loading } = useContractQuery(fetchHistory, undefined);

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <h3 className="font-semibold text-navy">{patient.fullName}</h3>
      <p className="text-sm text-navy/60">{patient.patientCode}</p>
      {"phoneDisplay" in patient && <p className="text-sm text-navy/60">{patient.phoneDisplay}</p>}
      {"age" in patient && patient.age !== undefined && <p className="text-sm text-navy/60">Age: {patient.age}</p>}
      {"address" in patient && patient.address && <p className="text-sm text-navy/60">{patient.address}</p>}

      <h4 className="mt-4 mb-2 font-semibold text-navy">Visit history</h4>
      {loading && <p className="text-sm text-navy/60">Loading…</p>}
      {history && history.items.length === 0 && <p className="text-sm text-navy/60">No previous visits.</p>}
      <div className="flex flex-col gap-2">
        {history?.items.map((v) => (
          <details key={v.id} className="rounded-md border border-line/60 p-2">
            <summary className="cursor-pointer text-sm">
              {new Date(v.createdAt).toLocaleDateString()} — <span className="capitalize">{v.status.replace("_", " ")}</span>
            </summary>
            <div className="mt-2">
              <VisitSummary visit={v} />
            </div>
          </details>
        ))}
      </div>
    </div>
  );
}
