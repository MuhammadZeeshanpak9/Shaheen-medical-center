"use client";

import { useCallback, useEffect, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { sumTotals } from "@/lib/money";
import type { ChargeLineType } from "@/lib/data/contract";

interface EditableLine {
  id?: string;
  lineType: ChargeLineType;
  description: string;
  amount: string; // kept as string while editing, parsed on save
  testId: string | null;
  customText: string | null;
}

export default function ChargesEditor({ visitId, onFinalized }: { visitId: string; onFinalized: () => void }) {
  const fetchCharges = useCallback(() => data.getVisitCharges(visitId), [visitId]);
  const { data: charges, loading, refetch } = useContractQuery(fetchCharges);

  const [lines, setLines] = useState<EditableLine[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (charges) {
      setLines(
        charges.lines.map((l) => ({
          id: l.id,
          lineType: l.lineType,
          description: l.description,
          amount: l.amount !== undefined ? String(l.amount) : "",
          testId: l.testId,
          customText: l.customText,
        })),
      );
    }
  }, [charges]);

  if (loading) return <p className="text-navy/60">Loading…</p>;
  if (!charges) return null;

  const runningTotal = sumTotals(lines.map((l) => Number(l.amount) || 0));

  function updateAmount(index: number, amount: string) {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, amount } : l)));
  }

  function removeOtherLine(index: number) {
    setLines((prev) => prev.filter((_, i) => i !== index));
  }

  function addOtherLine() {
    setLines((prev) => [...prev, { lineType: "other", description: "", amount: "", testId: null, customText: null }]);
  }

  function updateOtherDescription(index: number, description: string) {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, description } : l)));
  }

  async function handleSave() {
    setSaving(true);
    setMessage(null);
    const res = await data.saveVisitCharges(
      visitId,
      lines.map((l) => ({
        id: l.id,
        lineType: l.lineType,
        description: l.description,
        amount: l.amount === "" ? undefined : Number(l.amount),
        testId: l.testId,
        customText: l.customText,
      })),
    );
    setSaving(false);
    if (!res.ok) {
      setMessage(res.message);
      return;
    }
    refetch();
  }

  async function handleFinalize() {
    setSaving(true);
    setMessage(null);
    const saveRes = await data.saveVisitCharges(
      visitId,
      lines.map((l) => ({
        id: l.id,
        lineType: l.lineType,
        description: l.description,
        amount: l.amount === "" ? undefined : Number(l.amount),
        testId: l.testId,
        customText: l.customText,
      })),
    );
    if (!saveRes.ok) {
      setSaving(false);
      setMessage(saveRes.message);
      return;
    }
    const res = await data.finalizeCharges(visitId);
    setSaving(false);
    if (!res.ok) {
      setMessage(res.message);
      return;
    }
    window.open(`/portal/print/receipt-reception/${visitId}`, "_blank");
    onFinalized();
  }

  async function handleReopen() {
    const reason = prompt("Reason for reopening charges:");
    if (!reason) return;
    const res = await data.reopenCharges(visitId, reason);
    if (!res.ok) {
      setMessage(res.message);
      return;
    }
    refetch();
  }

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <h3 className="mb-3 font-semibold text-navy">Charges</h3>
      {message && <p className="mb-3 rounded-md bg-red-50 p-2 text-sm text-red-700">{message}</p>}

      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-line text-navy/60">
            <th className="py-2">Description</th>
            <th className="py-2">Amount</th>
            <th className="py-2"></th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, i) => (
            <tr key={line.id ?? `new-${i}`} className="border-b border-line/60">
              <td className="py-2">
                {line.lineType === "other" ? (
                  <input
                    value={line.description}
                    onChange={(e) => updateOtherDescription(i, e.target.value)}
                    placeholder="e.g. Dressing"
                    className="w-full rounded-md border border-line px-2 py-1"
                  />
                ) : (
                  <span className="capitalize">{line.description}</span>
                )}
              </td>
              <td className="py-2">
                <input
                  type="number"
                  value={line.amount}
                  onChange={(e) => updateAmount(i, e.target.value)}
                  className="w-28 rounded-md border border-line px-2 py-1"
                />
              </td>
              <td className="py-2">
                {line.lineType === "other" && (
                  <button onClick={() => removeOtherLine(i)} className="text-red-600 underline">
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <button onClick={addOtherLine} disabled={charges.finalized} className="mt-2 text-sm text-blue underline disabled:opacity-50">
        + Add line (procedure, injection, dressing...)
      </button>

      <div className="mt-3 flex justify-between border-t border-line pt-2 font-semibold text-navy">
        <span>Running total</span>
        <span>{runningTotal}</span>
      </div>

      <div className="mt-4 flex gap-3">
        {!charges.finalized ? (
          <>
            <button onClick={handleSave} disabled={saving} className="rounded-md border border-line px-4 py-2 text-sm font-semibold text-navy disabled:opacity-50">
              Save draft
            </button>
            <button onClick={handleFinalize} disabled={saving} className="rounded-md bg-blue px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
              Finalize and print receipt
            </button>
          </>
        ) : (
          <>
            <a
              href={`/portal/print/receipt-reception/${visitId}`}
              target="_blank"
              rel="noreferrer"
              className="rounded-md border border-line px-4 py-2 text-sm font-semibold text-navy"
            >
              Reprint receipt
            </a>
            <button onClick={handleReopen} className="rounded-md border border-red-300 px-4 py-2 text-sm font-semibold text-red-700">
              Reopen charges
            </button>
          </>
        )}
      </div>
    </div>
  );
}
