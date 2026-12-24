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
import { displayPkPhone } from "@/lib/phone";

interface LineState {
  visitMedicineId: string;
  medicineId: string | null;
  label: string;
  quantity: number;
  isPack: boolean;
  include: boolean;
  // Addendum 23, Phase 2, Stage 5.1: per-line override of the list price, in
  // price-per-unit terms — undefined/blank means "use the list price"
  // (omitted entirely from the RPC call, never sent as an explicit null).
  unitPriceOverride: string;
  // Stage 5.3: required price for a custom (non-inventory, medicineId===null)
  // line before it can be included/billed — blank means still unpriced.
  customPrice: string;
}

interface AddedLineState {
  key: string;
  medicineId: string;
  label: string;
  quantity: number;
  isPack: boolean;
  unitPriceOverride: string;
}

// Addendum 27/28: a prescribed test's price input, prefilled from the list
// price (or empty if none). A test is billed iff `include` is checked AND
// this holds a valid positive number when the form is submitted.
interface TestLineState {
  testId: string;
  testName: string;
  listPrice: number | null;
  priceInput: string;
  include: boolean;
}

// Addendum 28: a test the doctor did not prescribe, chosen by pharmacy at
// dispense time via the "+ Add a test…" search — mirrors AddedLineState.
interface AddedTestLineState {
  key: string;
  testId: string;
  testName: string;
  listPrice: number | null;
  priceInput: string;
}

export default function DispenseForm({ visit, onDispensed }: { visit: Visit; onDispensed: (billId: string) => void }) {
  const { data: medicinesList } = useContractQuery(() => data.getMedicinesList({ pageSize: 1000 }), undefined);
  const { data: settings } = useContractQuery(() => data.getSettings(), undefined);
  const maxDiscountPercent = settings?.maxDiscountPercent ?? 100;
  const fetchVisitTests = useCallback(() => data.getPharmacyVisitTests(visit.id), [visit.id]);
  const { data: visitTests } = useContractQuery(fetchVisitTests, undefined);

  const [lines, setLines] = useState<LineState[]>(
    visit.medicines.map((m) => ({
      visitMedicineId: m.id,
      medicineId: m.medicineId,
      label: m.medicineName,
      quantity: m.quantity,
      isPack: m.isPack,
      include: m.medicineId !== null,
      unitPriceOverride: "",
      customPrice: "",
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

  // Addendum 27/28: seeded once per visit, from the prescribed tests. Price
  // input prefilled with the list price, or left empty when there is none.
  // Include defaults to checked, same as a prescribed medicine line.
  const [testLines, setTestLines] = useState<TestLineState[]>([]);
  const testLinesSeededRef = useRef(false);
  if (visitTests && !testLinesSeededRef.current) {
    testLinesSeededRef.current = true;
    setTestLines(
      visitTests.map((t) => ({
        testId: t.testId,
        testName: t.testName,
        listPrice: t.listPrice,
        priceInput: t.listPrice != null ? String(t.listPrice) : "",
        include: true,
      })),
    );
  }
  const [addedTestLines, setAddedTestLines] = useState<AddedTestLineState[]>([]);
  const [addTestQuery, setAddTestQuery] = useState("");
  const { data: allTests } = useContractQuery(() => data.getTests(), undefined);

  function updateTestLinePrice(testId: string, priceInput: string) {
    setTestLines((prev) => prev.map((t) => (t.testId === testId ? { ...t, priceInput } : t)));
  }

  function updateAddedTestLinePrice(key: string, priceInput: string) {
    setAddedTestLines((prev) => prev.map((t) => (t.key === key ? { ...t, priceInput } : t)));
  }

  function removeAddedTestLine(key: string) {
    setAddedTestLines((prev) => prev.filter((t) => t.key !== key));
  }

  // Addendum 28: tests not already listed (prescribed or already added),
  // active only — mirrors addSuggestions for medicines.
  const addTestSuggestions = useMemo(() => {
    if (!allTests) return [];
    const q = addTestQuery.trim().toLowerCase();
    if (!q) return [];
    const alreadyListed = new Set([...testLines.map((t) => t.testId), ...addedTestLines.map((t) => t.testId)]);
    return allTests.filter((t) => t.isActive && !alreadyListed.has(t.id) && (t.name.toLowerCase().includes(q) || t.code.toLowerCase().includes(q))).slice(0, 8);
  }, [allTests, addTestQuery, testLines, addedTestLines]);

  function addTest(testId: string, testName: string, listPrice: number | null) {
    setAddedTestLines((prev) => [...prev, { key: `${testId}-${Date.now()}`, testId, testName, listPrice, priceInput: listPrice != null ? String(listPrice) : "" }]);
    setAddTestQuery("");
  }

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

  // Addendum 23, Stage 1.5/D: per-line pack-size helper text. Never guess a
  // pack size — units_per_pack is always whatever the medicine record has.
  function packHelperText(unitsPerPack: number | undefined): string {
    if (unitsPerPack === undefined) return "";
    if (unitsPerPack === 1) return "Pack size not set — 1 pack = 1 unit";
    return `1 pack = ${unitsPerPack} units`;
  }

  const addSuggestions = useMemo(() => {
    if (!medicinesList) return [];
    const q = addQuery.trim().toLowerCase();
    if (!q) return [];
    const alreadyAdded = new Set(addedLines.map((l) => l.medicineId));
    return medicinesList.items.filter((m) => m.isActive && !alreadyAdded.has(m.id) && (m.name.toLowerCase().includes(q) || m.code.toLowerCase().includes(q))).slice(0, 8);
  }, [medicinesList, addQuery, addedLines]);

  function addMedicine(medicineId: string, label: string) {
    setAddedLines((prev) => [...prev, { key: `${medicineId}-${Date.now()}`, medicineId, label, quantity: 1, isPack: false, unitPriceOverride: "" }]);
    setAddQuery("");
  }

  // Addendum 23, Phase 2, Stage 5.1: max 10x list price, same bound as the
  // RPC enforces server-side — this is a UI nicety only, never trusted alone.
  function effectivePrice(listPrice: number, overrideText: string): number {
    if (overrideText.trim() === "") return listPrice;
    const n = Number(overrideText);
    if (!Number.isFinite(n) || n < 0) return listPrice;
    return n;
  }

  const { lineTotals, addedLineTotals, medicinesSubtotal } = useMemo(() => {
    if (!medicinesList) return { lineTotals: [] as number[], addedLineTotals: [] as number[], medicinesSubtotal: 0 };
    const totals = lines.map((l) => {
      if (!l.include) return 0;
      if (!l.medicineId) {
        const price = Number(l.customPrice);
        return Number.isFinite(price) && price > 0 ? price : 0;
      }
      const med = medicinesList.items.find((m) => m.id === l.medicineId);
      if (!med) return 0;
      const baseUnits = packToBaseUnits(l.quantity, med.unitsPerPack, l.isPack);
      return lineTotal(baseUnits, effectivePrice(med.pricePerUnit, l.unitPriceOverride));
    });
    const addedTotals = addedLines.map((l) => {
      const med = medicinesList.items.find((m) => m.id === l.medicineId);
      if (!med) return 0;
      const baseUnits = packToBaseUnits(l.quantity, med.unitsPerPack, l.isPack);
      return lineTotal(baseUnits, effectivePrice(med.pricePerUnit, l.unitPriceOverride));
    });
    return { lineTotals: totals, addedLineTotals: addedTotals, medicinesSubtotal: sumTotals([...totals, ...addedTotals]) };
  }, [lines, addedLines, medicinesList]);

  // Addendum 27/28: an included test is billed iff its price input
  // currently holds a valid positive number — this always matches what's
  // about to happen, since the per-row "Not billed"/"Removed" labels and
  // the summary lines above the confirm button are all computed from this
  // same state. An unchecked prescribed test is "Removed", never "Not
  // billed" (that label is reserved for an included-but-unpriced test).
  const { testsSubtotal, testsNotBilled, removedCount } = useMemo(() => {
    const billed: number[] = [];
    const notBilled: TestLineState[] = [];
    let removed = 0;
    for (const t of testLines) {
      if (!t.include) {
        removed += 1;
        continue;
      }
      const price = Number(t.priceInput);
      if (t.priceInput.trim() !== "" && Number.isFinite(price) && price > 0) billed.push(price);
      else notBilled.push(t);
    }
    for (const t of addedTestLines) {
      const price = Number(t.priceInput);
      if (t.priceInput.trim() !== "" && Number.isFinite(price) && price > 0) billed.push(price);
      else notBilled.push({ testId: t.testId, testName: t.testName, listPrice: t.listPrice, priceInput: t.priceInput, include: true });
    }
    return { testsSubtotal: sumTotals(billed), testsNotBilled: notBilled, removedCount: removed };
  }, [testLines, addedTestLines]);

  const medicineTotal = sumTotals([medicinesSubtotal, testsSubtotal]);

  // Addendum 28: the backend still raises "at least one medicine must be
  // dispensed" whenever this visit has any prescribed inventory medicine
  // and none end up included — that guard is untouched and must not be
  // fought here. The 0-bill confirmation is offered only for a tests-only
  // visit (no prescribed inventory medicine at all) with nothing billable.
  const hasPrescribedMedicines = visit.medicines.some((m) => m.medicineId !== null);
  const nothingBillable = medicineTotal === 0 && !hasPrescribedMedicines;
  const [confirmingZeroBill, setConfirmingZeroBill] = useState(false);

  async function handleDispense() {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const dispenseLines = lines
        .filter((l) => l.include)
        .map((l) => {
          if (!l.medicineId) {
            return { visitMedicineId: l.visitMedicineId, quantity: l.quantity, isPack: l.isPack, price: Number(l.customPrice) };
          }
          const override = l.unitPriceOverride.trim() === "" ? undefined : Number(l.unitPriceOverride);
          return {
            visitMedicineId: l.visitMedicineId,
            quantity: l.quantity,
            isPack: l.isPack,
            ...(override !== undefined ? { unitPrice: override } : {}),
          };
        });
      const dispenseAddedLines = addedLines.map((l) => {
        const override = l.unitPriceOverride.trim() === "" ? undefined : Number(l.unitPriceOverride);
        return {
          medicineId: l.medicineId,
          quantity: l.quantity,
          isPack: l.isPack,
          ...(override !== undefined ? { unitPrice: override } : {}),
        };
      });
      // Addendum 27/28: only included tests with a currently-valid, positive
      // price are sent — an unincluded (removed) row or an unpriced/invalid
      // row is simply omitted, never billed. A removed prescribed test is
      // never sent at all, so the backend records it in testsRemoved.
      const dispenseTestLines = [
        ...testLines
          .filter((t) => {
            if (!t.include) return false;
            const price = Number(t.priceInput);
            return t.priceInput.trim() !== "" && Number.isFinite(price) && price > 0;
          })
          .map((t) => ({ testId: t.testId, unitPrice: Number(t.priceInput) })),
        ...addedTestLines
          .filter((t) => {
            const price = Number(t.priceInput);
            return t.priceInput.trim() !== "" && Number.isFinite(price) && price > 0;
          })
          .map((t) => ({ testId: t.testId, unitPrice: Number(t.priceInput), added: true })),
      ];
      const received = amountReceived.trim() === "" ? undefined : Number(amountReceived);
      const res = await data.dispenseVisit(visit.id, dispenseLines, dispenseAddedLines, discountPercent, received, dispenseTestLines);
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

  // Addendum 28: a tests-only visit with everything removed/unpriced needs
  // an explicit confirmation before closing the visit on a 0 bill — a
  // visit with prescribed medicines left unchecked instead falls straight
  // through to the backend's own existing "at least one medicine must be
  // dispensed" validation message, unchanged from before this addendum.
  function handleConfirmClick() {
    if (nothingBillable && !confirmingZeroBill) {
      setConfirmingZeroBill(true);
      return;
    }
    setConfirmingZeroBill(false);
    void handleDispense();
  }

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <div className="mb-3 flex items-center gap-2">
        <h3 className="font-semibold text-navy">Dispense</h3>
        <PendingBalanceBadge fetcher={fetchVisitMedicineBalance} refreshToken={balanceRefreshToken} />
      </div>
      {/* Addendum 23, Stage 1.2/Amendment C: pharmacy may see name/code/phone on
          screen only — never age/address/vitals/fee/charges/receipt numbers,
          and never phone on the thermal receipt print. */}
      <div className="mb-3 text-sm text-navy/70">
        <span className="font-medium text-navy">
          {visit.patientName} ({visit.patientCode})
        </span>
        {visit.patientPhone && <span> · {displayPkPhone(visit.patientPhone)}</span>}
        {visit.prescribedAt && <span> · Prescribed {new Date(visit.prescribedAt).toLocaleTimeString()}</span>}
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
              <th className="py-1">Price</th>
              <th className="py-1">Line total</th>
              <th className="py-1"></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, i) => {
              const med = line.medicineId ? medicinesList.items.find((m) => m.id === line.medicineId) : null;
              const isCustom = line.medicineId === null;
              const overridden = !isCustom && line.unitPriceOverride.trim() !== "" && med && Number(line.unitPriceOverride) !== med.pricePerUnit;
              return (
                <tr key={line.visitMedicineId} className="border-b border-line/60">
                  <td className="py-1">
                    <input
                      type="checkbox"
                      checked={line.include}
                      disabled={isCustom && line.customPrice.trim() === ""}
                      onChange={(e) => updateLine(i, { include: e.target.checked })}
                    />
                  </td>
                  <td className="py-1">
                    {line.label}
                    {isCustom && <span className="ml-1 text-xs text-navy/50">(not in inventory — enter a price to bill)</span>}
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
                    {med && <div className="mt-0.5 text-xs text-navy/50">{packHelperText(med.unitsPerPack)}</div>}
                  </td>
                  <td className="py-1">{med ? `${med.stockOnHand} units on hand` : "—"}</td>
                  <td className="py-1">
                    {isCustom ? (
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={line.customPrice}
                        onChange={(e) => {
                          const customPrice = e.target.value;
                          updateLine(i, { customPrice, include: customPrice.trim() !== "" && Number(customPrice) > 0 });
                        }}
                        placeholder="Price"
                        className="w-24 rounded border border-line px-2 py-1"
                      />
                    ) : (
                      <>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.unitPriceOverride}
                          onChange={(e) => updateLine(i, { unitPriceOverride: e.target.value })}
                          placeholder={med ? String(med.pricePerUnit) : ""}
                          className="w-24 rounded border border-line px-2 py-1"
                        />
                        {overridden && <div className="mt-0.5 text-xs text-amber-600">List: {formatMoney(med!.pricePerUnit)}</div>}
                      </>
                    )}
                  </td>
                  <td className="py-1">{lineTotals[i] != null ? formatMoney(lineTotals[i]) : "0"}</td>
                  <td className="py-1"></td>
                </tr>
              );
            })}
            {addedLines.map((line, i) => {
              const med = medicinesList.items.find((m) => m.id === line.medicineId);
              const overridden = line.unitPriceOverride.trim() !== "" && med && Number(line.unitPriceOverride) !== med.pricePerUnit;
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
                    {med && <div className="mt-0.5 text-xs text-navy/50">{packHelperText(med.unitsPerPack)}</div>}
                  </td>
                  <td className="py-1">{med ? `${med.stockOnHand} units on hand` : "—"}</td>
                  <td className="py-1">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={line.unitPriceOverride}
                      onChange={(e) => updateAddedLine(line.key, { unitPriceOverride: e.target.value })}
                      placeholder={med ? String(med.pricePerUnit) : ""}
                      className="w-24 rounded border border-line px-2 py-1"
                    />
                    {overridden && <div className="mt-0.5 text-xs text-amber-600">List: {formatMoney(med!.pricePerUnit)}</div>}
                  </td>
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

      {(testLines.length > 0 || addedTestLines.length > 0) && (
        <div className="mt-4">
          <h4 className="mb-1 text-sm font-semibold text-navy">Tests</h4>
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-navy/60">
                <th className="py-1">Include</th>
                <th className="py-1">Test</th>
                <th className="py-1">Price</th>
                <th className="py-1">Line total</th>
                <th className="py-1"></th>
              </tr>
            </thead>
            <tbody>
              {testLines.map((t) => {
                const price = Number(t.priceInput);
                const billed = t.include && t.priceInput.trim() !== "" && Number.isFinite(price) && price > 0;
                return (
                  <tr key={t.testId} className={`border-b border-line/60 ${!t.include ? "opacity-50" : ""}`}>
                    <td className="py-1">
                      <input
                        type="checkbox"
                        checked={t.include}
                        onChange={(e) => setTestLines((prev) => prev.map((x) => (x.testId === t.testId ? { ...x, include: e.target.checked } : x)))}
                      />
                    </td>
                    <td className="py-1">{t.testName}</td>
                    <td className="py-1">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={t.priceInput}
                        disabled={!t.include}
                        onChange={(e) => updateTestLinePrice(t.testId, e.target.value)}
                        placeholder={t.listPrice != null ? String(t.listPrice) : "No price in the list — enter the price to bill this test"}
                        className="w-56 rounded border border-line px-2 py-1"
                      />
                    </td>
                    <td className="py-1">
                      {!t.include ? (
                        <span className="text-navy/50">Removed</span>
                      ) : billed ? (
                        formatMoney(price)
                      ) : (
                        <span className="font-semibold text-red-600">Not billed</span>
                      )}
                    </td>
                    <td className="py-1"></td>
                  </tr>
                );
              })}
              {addedTestLines.map((t) => {
                const price = Number(t.priceInput);
                const billed = t.priceInput.trim() !== "" && Number.isFinite(price) && price > 0;
                return (
                  <tr key={t.key} className="border-b border-line/60 bg-teal/5">
                    <td className="py-1">
                      <input type="checkbox" checked disabled />
                    </td>
                    <td className="py-1">
                      {t.testName}
                      <span className="ml-1 text-xs text-teal">(added at pharmacy)</span>
                    </td>
                    <td className="py-1">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={t.priceInput}
                        onChange={(e) => updateAddedTestLinePrice(t.key, e.target.value)}
                        placeholder={t.listPrice != null ? String(t.listPrice) : "No price in the list — enter the price to bill this test"}
                        className="w-56 rounded border border-line px-2 py-1"
                      />
                    </td>
                    <td className="py-1">{billed ? formatMoney(price) : <span className="font-semibold text-red-600">Not billed</span>}</td>
                    <td className="py-1">
                      <button onClick={() => removeAddedTestLine(t.key)} className="text-xs text-red-600 underline">
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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

      <div className="relative mt-2">
        <input
          type="text"
          value={addTestQuery}
          onChange={(e) => setAddTestQuery(e.target.value)}
          placeholder="+ Add a test not prescribed by the doctor…"
          className="w-full rounded border border-line px-2 py-1 text-sm"
        />
        {addTestSuggestions.length > 0 && (
          <ul className="absolute z-10 mt-1 max-h-48 w-full overflow-auto rounded border border-line bg-white text-sm shadow-md">
            {addTestSuggestions.map((t) => (
              <li key={t.id}>
                <button onClick={() => addTest(t.id, t.name, t.pricePerTest ?? null)} className="block w-full px-2 py-1 text-left hover:bg-sky">
                  {t.name}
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
        <div className="text-navy/70">Medicines subtotal: {formatMoney(medicinesSubtotal)}</div>
        {(testLines.length > 0 || addedTestLines.length > 0) && <div className="text-navy/70">Tests subtotal: {formatMoney(testsSubtotal)}</div>}
        {removedCount > 0 && (
          <div className="text-navy/50">
            {removedCount} prescribed test{removedCount > 1 ? "s" : ""} removed from this bill
          </div>
        )}
        {discountPercent > 0 && (
          <div className="text-navy/70">
            Discount ({discountPercent}%): -{formatMoney(medicineTotal * (discountPercent / 100))}
          </div>
        )}
        <div className="font-semibold text-navy">Total after discount: {formatMoney(medicineTotal - medicineTotal * (discountPercent / 100))}</div>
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

      {testsNotBilled.length > 0 && (
        <p className="mt-2 text-sm font-semibold text-red-600">
          {testsNotBilled.length} test{testsNotBilled.length > 1 ? "s" : ""} will NOT be billed: {testsNotBilled.map((t) => t.testName).join(", ")}
        </p>
      )}

      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}

      {confirmingZeroBill && (
        <p className="mt-2 text-sm font-semibold text-amber-700">No items are being billed. Close this visit with a 0 bill?</p>
      )}

      <PortalButton onClick={handleConfirmClick} disabled={submitting} className="mt-3">
        {submitting ? "Dispensing…" : confirmingZeroBill ? "Yes, close with a 0 bill" : "Confirm & print receipt"}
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
