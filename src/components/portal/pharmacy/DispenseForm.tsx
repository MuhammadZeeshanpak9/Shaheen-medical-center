"use client";

import { useMemo, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import type { Visit } from "@/lib/data/contract";
import PortalButton from "@/components/portal/PortalButton";
import { packToBaseUnits, lineTotal, sumTotals } from "@/lib/money";

interface LineState {
  visitMedicineId: string;
  medicineId: string | null;
  label: string;
  quantity: number;
  isPack: boolean;
  include: boolean;
}

export default function DispenseForm({ visit, onDispensed }: { visit: Visit; onDispensed: (billId: string) => void }) {
  const { data: medicinesList } = useContractQuery(() => data.getMedicinesList({ pageSize: 1000 }), undefined);

  const [lines, setLines] = useState<LineState[]>(
    visit.medicines.map((m) => ({
      visitMedicineId: m.id,
      medicineId: m.medicineId,
      label: m.medicineName,
      quantity: m.quantity,
      isPack: m.isPack,
      include: m.medicineId !== null,
    })),
  );
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function updateLine(index: number, patch: Partial<LineState>) {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  const { lineTotals, medicineTotal } = useMemo(() => {
    if (!medicinesList) return { lineTotals: [] as number[], medicineTotal: 0 };
    const totals = lines.map((l) => {
      if (!l.include || !l.medicineId) return 0;
      const med = medicinesList.items.find((m) => m.id === l.medicineId);
      if (!med) return 0;
      const baseUnits = packToBaseUnits(l.quantity, med.unitsPerPack, l.isPack);
      return lineTotal(baseUnits, med.pricePerUnit);
    });
    return { lineTotals: totals, medicineTotal: sumTotals(totals) };
  }, [lines, medicinesList]);

  async function handleDispense() {
    setSubmitting(true);
    setError(null);
    const dispenseLines = lines.filter((l) => l.include).map((l) => ({ visitMedicineId: l.visitMedicineId, quantity: l.quantity, isPack: l.isPack }));
    const res = await data.dispenseVisit(visit.id, dispenseLines);
    setSubmitting(false);
    if (!res.ok) {
      if (res.code === "INSUFFICIENT_STOCK") {
        const details = res.details as { medicineName: string; available: number; requested: number };
        setError(`Insufficient stock for ${details.medicineName}: ${details.available} available, ${details.requested} requested.`);
      } else {
        setError(res.message);
      }
      return;
    }
    onDispensed(res.data.bill.id);
  }

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <h3 className="mb-3 font-semibold text-navy">Dispense</h3>

      {medicinesList && (
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line text-navy/60">
              <th className="py-1">Include</th>
              <th className="py-1">Medicine</th>
              <th className="py-1">Qty</th>
              <th className="py-1">Unit</th>
              <th className="py-1">Stock</th>
              <th className="py-1">Line total</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, i) => {
              const med = line.medicineId ? medicinesList.items.find((m) => m.id === line.medicineId) : null;
              const isCustom = line.medicineId === null;
              return (
                <tr key={line.visitMedicineId} className={`border-b border-line/60 ${isCustom ? "opacity-50" : ""}`}>
                  <td className="py-1">
                    <input type="checkbox" checked={line.include} disabled={isCustom} onChange={(e) => updateLine(i, { include: e.target.checked })} />
                  </td>
                  <td className="py-1">
                    {line.label}
                    {isCustom && <span className="ml-1 text-xs">(Not in inventory, not billable)</span>}
                  </td>
                  <td className="py-1">
                    <input
                      type="number"
                      min="0.5"
                      step="0.5"
                      value={line.quantity}
                      disabled={isCustom}
                      onChange={(e) => updateLine(i, { quantity: Number(e.target.value) })}
                      className="w-20 rounded border border-line px-2 py-1"
                    />
                  </td>
                  <td className="py-1">
                    <select
                      value={line.isPack ? "pack" : "unit"}
                      disabled={isCustom}
                      onChange={(e) => updateLine(i, { isPack: e.target.value === "pack" })}
                      className="rounded border border-line px-2 py-1"
                    >
                      <option value="unit">unit</option>
                      <option value="pack">pack</option>
                    </select>
                  </td>
                  <td className="py-1">{med ? `${med.stockOnHand} units on hand` : "—"}</td>
                  <td className="py-1">{lineTotals[i]?.toFixed(2) ?? "0.00"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <div className="mt-3 flex flex-col items-end gap-1 text-sm">
        <div className="font-semibold text-navy">Medicine total: {medicineTotal.toFixed(2)}</div>
        <p className="text-xs text-navy/50">Reception charges are not shown here — the full receipt total prints after dispensing.</p>
      </div>

      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}

      <PortalButton onClick={handleDispense} disabled={submitting} className="mt-3">
        {submitting ? "Dispensing…" : "Confirm & print receipt"}
      </PortalButton>
    </div>
  );
}
