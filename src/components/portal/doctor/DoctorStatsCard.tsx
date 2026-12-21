"use client";

import { forwardRef, useCallback, useImperativeHandle, useState } from "react";
import { data } from "@/lib/data";
import { useCurrentUser } from "@/lib/data/hooks";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import type { DoctorVisitStats, DoctorVisitStatsPeriod } from "@/lib/data/contract";

const PERIOD_LABELS: Record<DoctorVisitStatsPeriod, string> = {
  day: "Today",
  week: "This week",
  month: "This month",
};

export interface DoctorStatsCardHandle {
  refetch: () => void;
}

/**
 * Addendum 17, Part C: a doctor's own visit/unique-patient card, with a
 * day/week/month dropdown and a previous-period comparison. When
 * `doctorId` is passed (the admin per-doctor table's use), reads that
 * specific doctor's numbers instead of the caller's own.
 *
 * Addendum 23, Amendment A: previously fetched via a plain `useEffect` keyed
 * only on [period, doctorId], with no refetch trigger tied to a visit
 * finishing — the doctor had to change the period dropdown or reload the
 * page to see updated numbers after pressing Finish. Now uses
 * `useContractQuery` with a `queryKey` (forces a reset-and-refetch when
 * period/doctorId change) and, only when showing the LOGGED-IN doctor's own
 * stats (no `doctorId` prop passed — the admin per-doctor case never
 * subscribes to this), the doctor's own `realtimeScope` so it also refreshes
 * on visit-change events plus the existing 10s poll. A parent can also force
 * an immediate refetch via the exposed `refetch` imperative handle (used by
 * doctor/page.tsx right after a successful Finish/Reopen, since a realtime/
 * poll refresh could otherwise take up to ~10s to reflect it).
 */
const DoctorStatsCard = forwardRef<DoctorStatsCardHandle, { doctorId?: string; doctorLabel?: string }>(function DoctorStatsCard(
  { doctorId, doctorLabel },
  ref,
) {
  const [period, setPeriod] = useState<DoctorVisitStatsPeriod>("day");
  const { data: currentUser } = useCurrentUser();
  const isOwnStats = doctorId === undefined;

  const fetchStats = useCallback(() => data.getDoctorVisitStats(period, doctorId), [period, doctorId]);
  const { data: stats, error, refreshError, refetch } = useContractQuery(fetchStats, {
    queryKey: `${period}:${doctorId ?? "self"}`,
    realtimeScope: isOwnStats && currentUser ? { userId: currentUser.id, role: "doctor" } : undefined,
  });

  useImperativeHandle(ref, () => ({ refetch }), [refetch]);

  function delta(current: number, previous: number): string {
    const diff = current - previous;
    if (diff === 0) return "no change";
    return diff > 0 ? `+${diff} vs last ${period === "day" ? "day" : period === "week" ? "week" : "month"}` : `${diff} vs last ${period === "day" ? "day" : period === "week" ? "week" : "month"}`;
  }

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <div className="mb-2 flex items-center justify-between">
        {doctorLabel ? <h3 className="font-semibold text-navy">{doctorLabel}</h3> : <h3 className="font-semibold text-navy">My statistics</h3>}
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

      {/* A background poll/realtime refresh failed but we still have last-known numbers on screen — never replaces them with a blocking error. */}
      {!error && stats && refreshError && <p className="mt-1 text-xs text-amber-600">Couldn&apos;t refresh ({refreshError})</p>}
    </div>
  );
});

export default DoctorStatsCard;

// Re-export the stats type used by callers that only need it for typing a ref.
export type { DoctorVisitStats };
