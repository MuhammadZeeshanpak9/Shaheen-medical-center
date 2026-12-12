"use client";

import { useCallback, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";

export default function AdminAuditPage() {
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const fetcher = useCallback(
    () =>
      data.getAuditLog(
        { fromDate: fromDate ? new Date(fromDate).toISOString() : undefined, toDate: toDate ? new Date(toDate).toISOString() : undefined },
        { pageSize: 200 },
      ),
    [fromDate, toDate],
  );
  const { data: result, loading } = useContractQuery(fetcher, undefined);

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="mb-4 font-display text-xl font-semibold text-navy">Audit log</h1>
      <p className="mb-4 text-sm text-navy/60">Latest 200 entries, read-only.</p>

      <div className="mb-4 flex gap-3">
        <label className="flex flex-col gap-1 text-sm text-navy">
          From
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="rounded-md border border-line px-3 py-2 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-sm text-navy">
          To
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="rounded-md border border-line px-3 py-2 text-sm" />
        </label>
      </div>

      {loading && <p className="text-navy/60">Loading…</p>}

      {result && (
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line text-navy/60">
              <th className="py-2">Time</th>
              <th className="py-2">Actor</th>
              <th className="py-2">Action</th>
              <th className="py-2">Entity</th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((row) => (
              <tr key={row.id} className="border-b border-line/60">
                <td className="py-2">{new Date(row.createdAt).toLocaleString()}</td>
                <td className="py-2">{row.actorName}</td>
                <td className="py-2">{row.action}</td>
                <td className="py-2">
                  {row.entityType} ({row.entityId.slice(0, 12)}…)
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
