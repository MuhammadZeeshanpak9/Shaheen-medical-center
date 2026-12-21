"use client";

import { Fragment, useCallback, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { auditActionLabel } from "@/lib/audit-labels";

export default function AdminAuditPage() {
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const fetcher = useCallback(
    () =>
      data.listAuditLogReadable(
        { fromDate: fromDate ? new Date(fromDate).toISOString() : undefined, toDate: toDate ? new Date(toDate).toISOString() : undefined },
        200,
      ),
    [fromDate, toDate],
  );
  const { data: rows, loading } = useContractQuery(fetcher, undefined);

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="mb-4 font-display text-xl font-semibold text-navy">Audit log</h1>
      <p className="mb-4 text-sm text-navy/60">Latest 200 entries, read-only. Click a row to see the raw entity id and details.</p>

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

      {rows && (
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
            {rows.map((row) => {
              const expanded = expandedId === row.id;
              return (
                <Fragment key={row.id}>
                  <tr
                    className="cursor-pointer border-b border-line/60 hover:bg-sky/40"
                    onClick={() => setExpandedId(expanded ? null : row.id)}
                  >
                    <td className="py-2">
                      {new Date(row.createdAt).toLocaleString("en-PK", { timeZone: "Asia/Karachi" })}
                    </td>
                    <td className="py-2">{row.actorName}</td>
                    <td className="py-2">{auditActionLabel(row.action)}</td>
                    <td className="py-2">{row.entityDescription}</td>
                  </tr>
                  {expanded && (
                    <tr className="border-b border-line/60 bg-navy/5">
                      <td colSpan={4} className="py-2 px-2 text-xs text-navy/60">
                        <div>
                          Entity: {row.entityType} ({row.entityId})
                        </div>
                        {row.details != null && <pre className="mt-1 whitespace-pre-wrap break-all">{JSON.stringify(row.details, null, 2)}</pre>}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
