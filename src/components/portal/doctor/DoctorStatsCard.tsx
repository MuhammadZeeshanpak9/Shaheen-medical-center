"use client";

import { useEffect, useState } from "react";
import { data } from "@/lib/data";
import type { DoctorVisitStats, DoctorVisitStatsPeriod } from "@/lib/data/contract";

const PERIOD_LABELS: Record<DoctorVisitStatsPeriod, string> = {
  day: "Today",
  week: "This week",
  month: "This month",
};

/**
 * Addendum 17, Part C: a doctor's own visit/unique-patient card, with a
 * day/week/month dropdown and a previous-period comparison. When
 * `doctorId` is passed (the admin per-doctor table's use), reads that
 * specific doctor's numbers instead of the caller's own.
 */
export default function DoctorStatsCard({ doctorId, doctorLabel }: { doctorId?: string; doctorLabel?: string }) {
  const [period, setPeriod] = useState<DoctorVisitStatsPeriod>("day");
  const [stats, setStats] = useState<DoctorVisitStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    data.getDoctorVisitStats(period, doctorId).then((res) => {
      if (cancelled) return;
      if (res.ok) {
        setStats(res.data);
        setError(null);
      } else {
        setError(res.message);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [period, doctorId]);

  function delta(current: number, previous: number): string {
    const diff = current - previous;
    if (diff === 0) return "no change";
    return diff > 0 ? `+${diff} vs last ${period === "day" ? "day" : period === "week" ? "week" : "month"}` : `${diff} vs last ${period === "day" ? "day" : period === "week" ? "week" : "month"}`;
  }

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <div className="mb-2 flex items-center justify-between">
        {doctorLabel ? <h3 className="font-semibold text-navy">{doctorLabel}</h3> : <h3 className="font-semibold text-navy">My patients</h3>}
        <select
          value={period}
          onChange={(e) => setPeriod(e.target.value as DoctorVisitStatsPeriod)}
          className="rounded border border-line px-2 py-1 text-sm text-navy"
        >
          {(Object.keys(PERIOD_LABELS) as DoctorVisitStatsPeriod[]).map((p) => (
            <option key={p} value={p}>
              {PERIOD_LABELS[p]}
            </option>
          ))}
        </select>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      {!error && stats && (
        <div className="flex gap-6">
          <div>
            <p className="text-2xl font-semibold text-navy">{stats.periodVisits}</p>
            <p className="text-xs text-navy/60">
              visits ({delta(stats.periodVisits, stats.previousPeriodVisits)})
            </p>
          </div>
          <div>
            <p className="text-2xl font-semibold text-navy">{stats.periodUniquePatients}</p>
            <p className="text-xs text-navy/60">
              unique patients ({delta(stats.periodUniquePatients, stats.previousPeriodUniquePatients)})
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
