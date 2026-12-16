"use client";

import { useMemo, useState } from "react";
import type { Medicine } from "@/lib/data/contract";
import PortalButton from "@/components/portal/PortalButton";

export const URDU_DOSAGE_PHRASES = [
  "ایک گولی ناشتے سے پہلے",
  "ایک گولی رات کو",
  "ایک گولی صبح و شام",
  "ایک گولی صبح،دوپہر،شام",
  "ایک چمچ ناشتے کے بعد",
  "ایک چمچ ناشتے سے پہلے",
  "ایک چمچ رات کو",
  "ایک چمچ صبح و شام",
  "ایک چمچ صبح،،دوپہر،شام",
  "دو چمچ ناشتے سے پہلے",
  "دو چمچ ناشتے کے بعد",
  "دو چمچ رات کو",
  "دو چمچ صبح و شام",
  "دو چمچ صبح،دوپہر،شام",
  "ہفتے میں ایک بار",
  "مہینے میں چار بار",
] as const;

export interface MedicineLineDraft {
  medicineId: string | null;
  customText: string | null;
  label: string;
  quantity: number;
  isPack: boolean;
  instructions?: string;
}

export default function MedicinesTable({
  medicines,
  lines,
  onChange,
}: {
  medicines: Medicine[];
  lines: MedicineLineDraft[];
  onChange: (next: MedicineLineDraft[]) => void;
}) {
  const [query, setQuery] = useState("");
  const activeMeds = useMemo(() => medicines.filter((m) => m.isActive), [medicines]);
  const suggestions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const starts: Medicine[] = [];
    const contains: Medicine[] = [];
    for (const m of activeMeds) {
      const name = m.name.toLowerCase();
      if (name.startsWith(q)) starts.push(m);
      else if (name.includes(q)) contains.push(m);
    }
    return [...starts, ...contains].slice(0, 20);
  }, [activeMeds, query]);

  function addMedicine(med: Medicine) {
    onChange([...lines, { medicineId: med.id, customText: null, label: med.name, quantity: 1, isPack: false, instructions: "" }]);
    setQuery("");
  }

  function addCustom() {
    const text = query.trim();
    if (!text) return;
    onChange([...lines, { medicineId: null, customText: text, label: text, quantity: 1, isPack: false, instructions: "" }]);
    setQuery("");
  }

  function updateLine(index: number, patch: Partial<MedicineLineDraft>) {
    onChange(lines.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  function removeLine(index: number) {
    onChange(lines.filter((_, i) => i !== index));
  }

  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-navy">Medicines</label>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search medicine…"
        className="w-full rounded-md border border-line px-3 py-2 text-sm"
      />
      {query && (
        <ul className="mt-1 max-h-48 overflow-y-auto rounded-md border border-line bg-white text-sm shadow-sm">
          {suggestions.map((m) => (
            <li key={m.id}>
              <button onClick={() => addMedicine(m)} className="block w-full px-3 py-1.5 text-left hover:bg-sky/40">
                {m.name} {m.company ? `(${m.company})` : ""}
              </button>
            </li>
          ))}
          <li>
            <button onClick={addCustom} className="block w-full px-3 py-1.5 text-left text-navy/70 hover:bg-sky/40">
              Other: &quot;{query.trim()}&quot; (not billable — free text)
            </button>
          </li>
        </ul>
      )}

      {lines.length > 0 && (
        <table className="mt-3 w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line text-navy/60">
              <th className="py-1">Medicine</th>
              <th className="py-1">Qty</th>
              <th className="py-1">Unit</th>
              <th className="py-1">Instructions</th>
              <th className="py-1"></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, i) => (
              <tr key={i} className="border-b border-line/60">
                <td className="py-1">
                  {line.label}
                  {line.medicineId === null && <span className="ml-1 text-xs text-navy/40">(not in inventory)</span>}
                </td>
                <td className="py-1">
                  <input
                    type="number"
                    min="0.5"
                    step="0.5"
                    value={line.quantity}
                    onChange={(e) => updateLine(i, { quantity: Number(e.target.value) })}
                    className="w-20 rounded border border-line px-2 py-1"
                  />
                </td>
                <td className="py-1">
                  <select value={line.isPack ? "pack" : "unit"} onChange={(e) => updateLine(i, { isPack: e.target.value === "pack" })} className="rounded border border-line px-2 py-1">
                    <option value="unit">unit</option>
                    <option value="pack">pack</option>
                  </select>
                </td>
                <td className="py-1">
                  <select
                    value={line.instructions && (URDU_DOSAGE_PHRASES as readonly string[]).includes(line.instructions) ? line.instructions : line.instructions ? "__other__" : ""}
                    onChange={(e) => updateLine(i, { instructions: e.target.value === "__other__" ? "" : e.target.value })}
                    dir="rtl"
                    className="w-full rounded border border-line px-2 py-1"
                  >
                    <option value="">-- Select dosage --</option>
                    {URDU_DOSAGE_PHRASES.map((phrase) => (
                      <option key={phrase} value={phrase}>
                        {phrase}
                      </option>
                    ))}
                    <option value="__other__">Other (type manually)</option>
                  </select>
                  {(!line.instructions || !(URDU_DOSAGE_PHRASES as readonly string[]).includes(line.instructions)) && (
                    <input
                      value={line.instructions ?? ""}
                      onChange={(e) => updateLine(i, { instructions: e.target.value })}
                      placeholder="e.g. 1 tablet twice daily"
                      dir="rtl"
                      className="mt-1 w-full rounded border border-line px-2 py-1"
                    />
                  )}
                </td>
                <td className="py-1">
                  <PortalButton variant="secondary" onClick={() => removeLine(i)} className="px-2 py-1 text-xs">
                    Remove
                  </PortalButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
