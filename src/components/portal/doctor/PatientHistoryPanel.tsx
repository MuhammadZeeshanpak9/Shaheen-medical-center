"use client";

import { useRef, useState } from "react";
import { data } from "@/lib/data";
import type { PatientHistoryVisit } from "@/lib/data/contract";
import { formatKarachiDate } from "@/lib/datetime";

const PAGE_SIZE = 20;

/**
 * Cross-doctor patient history panel (Addendum 17, Part B) — distinct from
 * the same-doctor "previous visits" panel in ConsultationForm: this one
 * calls getPatientHistory, which any doctor (not just the one who has
 * treated this patient before) or admin may read. Fires exactly one
 * 'patient_history_viewed' audit row per OPEN, never per "show more" page.
 */
export default function PatientHistoryPanel({ patientId }: { patientId: string }) {
  const [open, setOpen] = useState(false);
  const [visits, setVisits] = useState<PatientHistoryVisit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const loggedRef = useRef(false);

  async function loadPage(before?: string) {
    setLoading(true);
    setError(null);
    const res = await data.getPatientHistory(patientId, PAGE_SIZE, before);
    setLoading(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setVisits((prev) => (before ? [...prev, ...res.data] : res.data));
    setHasMore(res.data.length === PAGE_SIZE);
  }

  async function handleToggle() {
    const next = !open;
    setOpen(next);
    if (next && !loggedRef.current) {
      loggedRef.current = true;
      data.markPatientHistoryViewed(patientId);
      loadPage();
    }
  }

  function handleShowMore() {
    const last = visits[visits.length - 1];
    if (last) loadPage(last.visitDate);
  }

  return (
    <div className="flex flex-col gap-2">
      <button onClick={handleToggle} className="text-left text-sm text-blue underline">
        {open ? "Hide" : "Show"} full patient history
      </button>
      {open && (
        <div className="flex flex-col gap-2 rounded-md border border-line/60 bg-sky/10 p-3">
          {error && <p className="text-sm text-red-700">{error}</p>}
          {!error && loading && visits.length === 0 && <p className="text-sm text-navy/60">Loading…</p>}
          {!error && !loading && visits.length === 0 && <p className="text-sm text-navy/60">No finished visits yet.</p>}
          {visits.map((v) => (
            <details key={v.visitId} className="rounded-md border border-line/60 bg-white p-2">
              <summary className="cursor-pointer text-sm">
                {formatKarachiDate(new Date(v.visitDate))} — Dr. {v.doctorName}
                {v.diagnoses.length > 0 && <span className="text-navy/60"> · {v.diagnoses.join(", ")}</span>}
              </summary>
              <div className="mt-2 flex flex-col gap-1 text-sm">
                {v.vitals && Object.keys(v.vitals).length > 0 && (
                  <p>
                    <span className="text-navy/60">Vitals:</span>{" "}
                    {Object.entries(v.vitals)
                      .map(([k, val]) => `${k}: ${val}`)
                      .join(", ")}
                  </p>
                )}
                {v.symptoms.length > 0 && (
                  <p>
                    <span className="text-navy/60">Symptoms:</span> {v.symptoms.join(", ")}
                  </p>
                )}
                {v.diagnoses.length > 0 && (
                  <p>
                    <span className="text-navy/60">Diagnoses:</span> {v.diagnoses.join(", ")}
                  </p>
                )}
                {v.medicines.length > 0 && (
                  <div>
                    <span className="text-navy/60">Medicines:</span>
                    <ul className="ml-4 list-disc">
                      {v.medicines.map((m, i) => (
                        <li key={i}>
                          {m.name} — qty {m.quantity}
                          {m.isPack ? " (pack)" : ""}
                          {m.instructions ? ` — ${m.instructions}` : ""}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {v.tests.length > 0 && (
                  <p>
                    <span className="text-navy/60">Tests:</span> {v.tests.join(", ")}
                  </p>
                )}
              </div>
            </details>
          ))}
          {hasMore && (
            <button onClick={handleShowMore} disabled={loading} className="text-left text-sm text-blue underline">
              {loading ? "Loading…" : "Show more"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
