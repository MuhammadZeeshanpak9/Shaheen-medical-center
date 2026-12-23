"use client";

import { useCallback, useMemo, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { karachiDateKey } from "@/lib/datetime";
import type { SalesReportGroupBy } from "@/lib/data/contract";

const GROUP_BY_OPTIONS: { value: SalesReportGroupBy; label: string }[] = [
  { value: "day", label: "Daily" },
  { value: "week", label: "Weekly" },
  { value: "month", label: "Monthly" },
];

function defaultFromDate(): string {
  const d = new Date();
  d.setDate(d.getDate() - 30);
  return karachiDateKey(d);
}

export default function AdminSalesPage() {
  const [fromDate, setFromDate] = useState(defaultFromDate());
  const [toDate, setToDate] = useState(karachiDateKey(new Date()));
  const [groupBy, setGroupBy] = useState<SalesReportGroupBy>("day");

  const fetcher = useCallback(() => {
    // Date inputs are Karachi calendar days; widen to full-day UTC bounds so the
    // boundary day is never dropped by a straight string/ISO comparison.
    const fromIso = new Date(`${fromDate}T00:00:00+05:00`).toISOString();
    const toIso = new Date(`${toDate}T23:59:59+05:00`).toISOString();
    return data.getSalesReport({ fromDate: fromIso, toDate: toIso, groupBy });
  }, [fromDate, toDate, groupBy]);
  const { data: report, loading } = useContractQuery(fetcher, undefined);

  const currency = useMemo(() => new Intl.NumberFormat("en-PK", { maximumFractionDigits: 0 }), []);

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="mb-4 font-display text-xl font-semibold text-navy">Sales report</h1>

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm text-navy">
          From
          <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="rounded-md border border-line px-3 py-2 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-sm text-navy">
          To
          <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="rounded-md border border-line px-3 py-2 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-sm text-navy">
          Group by
          <select
            value={groupBy}
            onChange={(e) => setGroupBy(e.target.value as SalesReportGroupBy)}
            className="rounded-md border border-line px-3 py-2 text-sm"
          >
            {GROUP_BY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <p className="mb-4 text-sm text-navy/60">Counts only visits pharmacy has fully dispensed within the selected range.</p>

      {loading && <p className="text-navy/60">Loading…</p>}

      {report && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-6">
            <div className="rounded-md border border-line bg-white p-3">
              <p className="text-xs text-navy/50">Visits</p>
              <p className="text-lg font-semibold text-navy">{report.totals.visitCount}</p>
            </div>
            <div className="rounded-md border border-line bg-white p-3">
              <p className="text-xs text-navy/50">Reception total</p>
              <p className="text-lg font-semibold text-navy">{currency.format(report.totals.receptionTotal)}</p>
            </div>
            <div className="rounded-md border border-line bg-white p-3">
              <p className="text-xs text-navy/50">Medicines</p>
              <p className="text-lg font-semibold text-navy">{currency.format(report.totals.medicinesTotal)}</p>
            </div>
            <div className="rounded-md border border-line bg-white p-3">
              {/* Addendum 27: tests are billed at pharmacy, folded into the
                  same bill as medicines — split out here via bill_items.kind,
                  scoped strictly to visit bills (never a walk-in bill's own
                  test line, which stays in its own walkinTotal bucket below). */}
              <p className="text-xs text-navy/50">Tests</p>
              <p className="text-lg font-semibold text-navy">{currency.format(report.totals.testsTotal)}</p>
            </div>
            <div className="rounded-md border border-blue bg-sky/20 p-3">
              <p className="text-xs text-navy/50">Grand total (visits)</p>
              <p className="text-lg font-semibold text-navy">{currency.format(report.totals.grandTotal)}</p>
            </div>
            <div className="rounded-md border border-teal bg-teal/10 p-3">
              <p className="text-xs text-navy/50">Walk-in bills total</p>
              <p className="text-lg font-semibold text-navy">{currency.format(report.totals.walkinTotal)}</p>
            </div>
          </div>
          <p className="mb-4 text-xs text-navy/50">
            Walk-in bill revenue (including any test line on a walk-in bill) is reported separately in its own total — never included in the visit Medicines/Tests/grand total figures above.
          </p>

          {report.rows.length === 0 ? (
            <p className="text-navy/60">No dispensed visits in this range.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line text-navy/60">
                  <th className="py-2">Period</th>
                  <th className="py-2">Visits</th>
                  <th className="py-2">Reception total</th>
                  <th className="py-2">Medicines</th>
                  <th className="py-2">Tests</th>
                  <th className="py-2">Grand total (visits)</th>
                  <th className="py-2">Walk-in bills total</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.periodStart} className="border-b border-line/60">
                    <td className="py-2">{r.periodLabel}</td>
                    <td className="py-2">{r.visitCount}</td>
                    <td className="py-2">{currency.format(r.receptionTotal)}</td>
                    <td className="py-2">{currency.format(r.medicinesTotal)}</td>
                    <td className="py-2">{currency.format(r.testsTotal)}</td>
                    <td className="py-2 font-semibold">{currency.format(r.grandTotal)}</td>
                    <td className="py-2 font-semibold text-teal">{currency.format(r.walkinTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
