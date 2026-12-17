"use client";

import { useCallback, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import type { DoctorVisitStats, DoctorVisitStatsPeriod } from "@/lib/data/contract";

const PERIOD_OPTIONS: { value: DoctorVisitStatsPeriod; label: string }[] = [
  { value: "day", label: "Today" },
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
];

function DoctorStatsRow({ doctorId, doctorName, period }: { doctorId: string; doctorName: string; period: DoctorVisitStatsPeriod }) {
  const fetcher = useCallback(() => data.getDoctorVisitStats(period, doctorId), [period, doctorId]);
  const { data: stats } = useContractQuery(fetcher, undefined);

  return (
    <tr className="border-b border-line/60">
      <td className="py-2">{doctorName}</td>
      <td className="py-2">{stats ? stats.periodVisits : "…"}</td>
      <td className="py-2">{stats ? stats.periodUniquePatients : "…"}</td>
      <td className="py-2 text-navy/60">{stats ? stats.previousPeriodVisits : "…"}</td>
      <td className="py-2 text-navy/60">{stats ? stats.previousPeriodUniquePatients : "…"}</td>
    </tr>
  );
}

export default function AdminDoctorStatsPage() {
  const [period, setPeriod] = useState<DoctorVisitStatsPeriod>("day");
  const { data: usersResult, loading } = useContractQuery(() => data.getUsers({ pageSize: 100 }), undefined);

  const doctors = (usersResult?.items ?? []).filter((u) => u.role === "doctor" && u.isActive);

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="font-display text-xl font-semibold text-navy">Doctor visit statistics</h1>
        <label className="flex items-center gap-2 text-sm text-navy">
          Period
          <select
            value={period}
            onChange={(e) => setPeriod(e.target.value as DoctorVisitStatsPeriod)}
            className="rounded-md border border-line px-3 py-2 text-sm"
          >
            {PERIOD_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {loading && <p className="text-navy/60">Loading…</p>}

      {!loading && doctors.length === 0 && <p className="text-navy/60">No active doctors.</p>}

      {!loading && doctors.length > 0 && (
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line text-navy/60">
              <th className="py-2">Doctor</th>
              <th className="py-2">Visits</th>
              <th className="py-2">Unique patients</th>
              <th className="py-2">Visits (previous period)</th>
              <th className="py-2">Unique patients (previous period)</th>
            </tr>
          </thead>
          <tbody>
            {doctors.map((doc) => (
              <DoctorStatsRow key={doc.id} doctorId={doc.id} doctorName={doc.fullName} period={period} />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
