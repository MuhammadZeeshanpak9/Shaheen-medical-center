"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import type { Visit } from "@/lib/data/contract";
import PortalButton from "@/components/portal/PortalButton";
import PendingBalanceBadge from "@/components/portal/PendingBalanceBadge";
import ReceivePaymentAction from "@/components/portal/ReceivePaymentAction";
import { packToBaseUnits, lineTotal, sumTotals, formatMoney } from "@/lib/money";
import { friendlyErrorMessage } from "@/lib/friendly-error";

interface LineState {
  visitMedicineId: string;
  medicineId: string | null;
  label: string;
  quantity: number;
  isPack: boolean;
  include: boolean;
}

interface AddedLineState {
  key: string;
  medicineId: string;
  label: string;
  quantity: number;
  isPack: boolean;
}

export default function DispenseForm({ visit, onDispensed }: { visit: Visit; onDispensed: (billId: string) => void }) {
  const { data: medicinesList } = useContractQuery(() => data.getMedicinesList({ pageSize: 1000 }), undefined);
  const { data: settings } = useContractQuery(() => data.getSettings(), undefined);
  const maxDiscountPercent = settings?.maxDiscountPercent ?? 100;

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
  const [addedLines, setAddedLines] = useState<AddedLineState[]>([]);
  const [addQuery, setAddQuery] = useState("");
  const [discountPercent, setDiscountPercent] = useState(0);
  const [amountReceived, setAmountReceived] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [balanceRefreshToken, setBalanceRefreshToken] = useState(0);

  const fetchVisitMedicineBalance = useCallback(() => data.getVisitMedicineBalance(visit.id), [visit.id]);

  function updateLine(index: number, patch: Partial<LineState>) {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  function updateAddedLine(key: string, patch: Partial<AddedLineState>) {
    setAddedLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function removeAddedLine(key: string) {
    setAddedLines((prev) => prev.filter((l) => l.key !== key));
  }

  const addSuggestions = useMemo(() => {
    if (!medicinesList) return [];
    const q = addQuery.trim().toLowerCase();
    if (!q) return [];
    const alreadyAdded = new Set(addedLines.map((l) => l.medicineId));
    return medicinesList.items.filter((m) => m.isActive && !alreadyAdded.has(m.id) && (m.name.toLowerCase().includes(q) || m.code.toLowerCase().includes(q))).slice(0, 8);
  }, [medicinesList, addQuery, addedLines]);

  function addMedicine(medicineId: string, label: string) {
    setAddedLines((prev) => [...prev, { key: `${medicineId}-${Date.now()}`, medicineId, label, quantity: 1, isPack: false }]);
    setAddQuery("");
  }

  const { lineTotals, addedLineTotals, medicineTotal } = useMemo(() => {
    if (!medicinesList) return { lineTotals: [] as number[], addedLineTotals: [] as number[], medicineTotal: 0 };
    const totals = lines.map((l) => {
      if (!l.include || !l.medicineId) return 0;
      const med = medicinesList.items.find((m) => m.id === l.medicineId);
      if (!med) return 0;
      const baseUnits = packToBaseUnits(l.quantity, med.unitsPerPack, l.isPack);
      return lineTotal(baseUnits, med.pricePerUnit);
    });
    const addedTotals = addedLines.map((l) => {
      const med = medicinesList.items.find((m) => m.id === l.medicineId);
      if (!med) return 0;
      const baseUnits = packToBaseUnits(l.quantity, med.unitsPerPack, l.isPack);
      return lineTotal(baseUnits, med.pricePerUnit);
    });
    return { lineTotals: totals, addedLineTotals: addedTotals, medicineTotal: sumTotals([...totals, ...addedTotals]) };
  }, [lines, addedLines, medicinesList]);

  async function handleDispense() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const dispenseLines = lines.filter((l) => l.include).map((l) => ({ visitMedicineId: l.visitMedicineId, quantity: l.quantity, isPack: l.isPack }));
      const dispenseAddedLines = addedLines.map((l) => ({ medicineId: l.medicineId, quantity: l.quantity, isPack: l.isPack }));
      const received = amountReceived.trim() === "" ? undefined : Number(amountReceived);
      const res = await data.dispenseVisit(visit.id, dispenseLines, dispenseAddedLines, discountPercent, received);
      if (!res.ok) {
        if (res.code === "INSUFFICIENT_STOCK") {
          const details = res.details as { medicineName: string; available: number; requested: number };
          setError(`Insufficient stock for ${details.medicineName}: ${details.available} available, ${details.requested} requested.`);
        } else {
          setError(friendlyErrorMessage(res));
        }
        return;
      }
      setBalanceRefreshToken((t) => t + 1);
      onDispensed(res.data.bill.id);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <div className="mb-3 flex items-center gap-2">
        <h3 className="font-semibold text-navy">Dispense</h3>
        <PendingBalanceBadge fetcher={fetchVisitMedicineBalance} refreshToken={balanceRefreshToken} />
      </div>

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
              <th className="py-1"></th>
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
                  <td className="py-1">{lineTotals[i] != null ? formatMoney(lineTotals[i]) : "0"}</td>
                  <td className="py-1"></td>
                </tr>
              );
            })}
            {addedLines.map((line, i) => {
              const med = medicinesList.items.find((m) => m.id === line.medicineId);
              return (
                <tr key={line.key} className="border-b border-line/60 bg-teal/5">
                  <td className="py-1">
                    <input type="checkbox" checked disabled />
                  </td>
                  <td className="py-1">
                    {line.label}
                    <span className="ml-1 text-xs text-teal">(added by pharmacy)</span>
                  </td>
                  <td className="py-1">
                    <input
                      type="number"
                      min="0.5"
                      step="0.5"
                      value={line.quantity}
                      onChange={(e) => updateAddedLine(line.key, { quantity: Number(e.target.value) })}
                      className="w-20 rounded border border-line px-2 py-1"
                    />
                  </td>
                  <td className="py-1">
                    <select
                      value={line.isPack ? "pack" : "unit"}
                      onChange={(e) => updateAddedLine(line.key, { isPack: e.target.value === "pack" })}
                      className="rounded border border-line px-2 py-1"
                    >
                      <option value="unit">unit</option>
                      <option value="pack">pack</option>
                    </select>
                  </td>
                  <td className="py-1">{med ? `${med.stockOnHand} units on hand` : "—"}</td>
                  <td className="py-1">{addedLineTotals[i] != null ? formatMoney(addedLineTotals[i]) : "0"}</td>
                  <td className="py-1">
                    <button onClick={() => removeAddedLine(line.key)} className="text-xs text-red-600 underline">
                      Remove
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <div className="relative mt-3">
        <input
          type="text"
          value={addQuery}
          onChange={(e) => setAddQuery(e.target.value)}
          placeholder="+ Add a medicine not prescribed by the doctor…"
          className="w-full rounded border border-line px-2 py-1 text-sm"
        />
        {addSuggestions.length > 0 && (
          <ul className="absolute z-10 mt-1 max-h-48 w-full overflow-auto rounded border border-line bg-white text-sm shadow-md">
            {addSuggestions.map((m) => (
              <li key={m.id}>
                <button onClick={() => addMedicine(m.id, m.name)} className="block w-full px-2 py-1 text-left hover:bg-sky">
                  {m.name} <span className="text-navy/50">({m.stockOnHand} on hand)</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-3 flex flex-col items-end gap-1 text-sm">
        <div className="flex items-center gap-2">
          <label htmlFor="discountPercent" className="text-navy/70">
            Discount % (max {maxDiscountPercent}%)
          </label>
          <input
            id="discountPercent"
            type="number"
            min="0"
            max={maxDiscountPercent}
            step="0.5"
            value={discountPercent}
            onChange={(e) => setDiscountPercent(Math.min(maxDiscountPercent, Math.max(0, Number(e.target.value))))}
            className="w-20 rounded border border-line px-2 py-1 text-right"
          />
        </div>
        <div className="text-navy/70">Medicine subtotal: {formatMoney(medicineTotal)}</div>
        {discountPercent > 0 && (
          <div className="text-navy/70">
            Discount ({discountPercent}%): -{formatMoney(medicineTotal * (discountPercent / 100))}
          </div>
        )}
        <div className="font-semibold text-navy">Medicine total after discount: {formatMoney(medicineTotal - medicineTotal * (discountPercent / 100))}</div>
        <p className="text-xs text-navy/50">Reception charges are not shown here — the full receipt total prints after dispensing.</p>
        <div className="flex items-center gap-2">
          <label htmlFor="amountReceived" className="text-navy/70">
            Amount received (leave blank for full amount)
          </label>
          <input
            id="amountReceived"
            type="number"
            min="0"
            step="0.01"
            value={amountReceived}
            onChange={(e) => setAmountReceived(e.target.value)}
            placeholder="Full amount"
            className="w-28 rounded border border-line px-2 py-1 text-right"
          />
        </div>
      </div>

      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}

      <PortalButton onClick={handleDispense} disabled={submitting} className="mt-3">
        {submitting ? "Dispensing…" : "Confirm & print receipt"}
      </PortalButton>

      <div className="mt-4 border-t border-line pt-3">
        <h4 className="mb-2 text-sm font-semibold text-navy">Receive a pending medicine payment</h4>
        <ReceiveMedicinePaymentInline visitId={visit.id} onReceived={() => setBalanceRefreshToken((t) => t + 1)} />
      </div>
    </div>
  );
}

function ReceiveMedicinePaymentInline({ visitId, onReceived }: { visitId: string; onReceived: () => void }) {
  const fetchBalance = useCallback(() => data.getVisitMedicineBalance(visitId), [visitId]);
  const { data: balance, refetch } = useContractQuery(fetchBalance, undefined);

  if (!balance || balance <= 0) return <p className="text-sm text-navy/60">No medicine balance is currently pending for this visit.</p>;

  return (
    <ReceivePaymentAction
      balance={balance}
      onReceive={(amount, idempotencyKey) => data.receiveMedicinePaymentForVisit({ visitId, amount, idempotencyKey })}
      onReceived={() => {
        refetch();
        onReceived();
      }}
    />
  );
}
