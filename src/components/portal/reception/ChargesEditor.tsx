"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { sumTotals } from "@/lib/money";
import type { ChargeLineType } from "@/lib/data/contract";
import { friendlyErrorMessage } from "@/lib/friendly-error";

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
  const { data: charges, loading, refetch } = useContractQuery(fetchCharges, { queryKey: visitId });
  const fetchVisit = useCallback(() => data.getVisit(visitId), [visitId]);
  const { data: visit, refetch: refetchVisit } = useContractQuery(fetchVisit, { queryKey: visitId });

  const [lines, setLines] = useState<EditableLine[]>([]);
  const [saving, setSaving] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // Addendum 23, Stage 2.1: required 3-way choice, nothing preselected.
  // full -> p_amount_received omitted; partial -> the typed amount;
  // not-yet -> the literal number 0 (never coerced to undefined/null).
  const [paymentChoice, setPaymentChoice] = useState<"full" | "partial" | "not-yet" | null>(null);
  const [partialAmount, setPartialAmount] = useState("");
  const [staleNotice, setStaleNotice] = useState(false);

  function seedLinesFrom(source: NonNullable<typeof charges>) {
    setLines(
      source.lines.map((l) => ({
        id: l.id,
        lineType: l.lineType,
        description: l.description,
        amount: l.amount !== undefined ? String(l.amount) : "",
        testId: l.testId,
        customText: l.customText,
      })),
    );
  }

  // Addendum 22, item 1 + 1c: seed `lines` once per visitId (never again
  // merely because `charges` got a new identity from a background poll —
  // that would silently clobber the reception user's unsaved typing, which
  // was the actual root cause of the "typed data disappears" bug). A
  // queryKey switch on the hook already resets `charges` to null when
  // visitId changes, so re-seeding on `[visitId]` plus a late-arriving
  // charges object that actually belongs to this visitId is safe.
  const seededForVisitIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!charges || charges.visitId !== visitId) return;
    if (seededForVisitIdRef.current === visitId) return;
    seededForVisitIdRef.current = visitId;
    seedLinesFrom(charges);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visitId, charges]);

  // If the server's charges changed under the user for a reason they didn't
  // cause (e.g. another tab/device finalized or edited it), never silently
  // overwrite — just flag it with a small non-blocking notice.
  useEffect(() => {
    if (!charges || charges.visitId !== visitId) return;
    if (seededForVisitIdRef.current !== visitId) return;
    const currentTotal = sumTotals(lines.map((l) => Number(l.amount) || 0));
    if (charges.total !== currentTotal && charges.finalized) {
      setStaleNotice(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
    setStaleNotice(false);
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
      setMessage(friendlyErrorMessage(saveRes));
      return;
    }
    let received: number | undefined;
    if (!isReduction) {
      if (paymentChoice === "partial") received = Number(partialAmount);
      else if (paymentChoice === "not-yet") received = 0;
      // paymentChoice === "full" -> received stays undefined (full outstanding amount).
    }
    const res = await data.finalizeCharges(visitId, received);
    setSaving(false);
    if (!res.ok) {
      setMessage(friendlyErrorMessage(res));
      return;
    }
    window.open(`/portal/print/receipt-reception/${visitId}`, "_blank");
    onFinalized();
  }

  async function handleReopen() {
    if (reopening) return;
    const reason = prompt("Reason for reopening charges:");
    if (!reason) return;
    setReopening(true);
    try {
      const res = await data.reopenCharges(visitId, reason);
      if (!res.ok) {
        setMessage(friendlyErrorMessage(res));
        return;
      }
      setPaymentChoice(null);
      setPartialAmount("");
      setStaleNotice(false);
      // Charges after a reopen are a genuinely new editable draft (possibly
      // with different lines than what was last finalized) — re-seed from
      // the server's post-reopen state rather than keeping stale local lines.
      seededForVisitIdRef.current = null;
      refetch();
      refetchVisit();
    } finally {
      setReopening(false);
    }
  }

  // Step 2b: first finalize (no receiptNumber yet) vs. a re-finalize (already
  // has one). A re-finalize with a higher revised total only asks for the
  // ADDITIONAL amount received now; a reduction has nothing new to collect.
  const isRefinalize = !!visit?.receiptNumber;
  const isReduction = isRefinalize && runningTotal < (charges.total ?? 0);
  const canFinalize =
    isReduction ||
    (paymentChoice === "full" || paymentChoice === "not-yet"
      ? true
      : paymentChoice === "partial"
        ? partialAmount.trim() !== "" && Number(partialAmount) >= 0
        : false);

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <h3 className="mb-3 font-semibold text-navy">Charges</h3>
      {staleNotice && (
        <p className="mb-3 rounded-md bg-amber-50 p-2 text-sm text-amber-800">
          These charges changed elsewhere since you opened this screen. Your unsaved edits here are kept — reopen or refresh if you want to see the latest.
        </p>
      )}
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

      {charges.prescribedTestNames.length > 0 && (
        <p className="mt-2 text-sm text-navy/60">
          Tests ({charges.prescribedTestNames.join(", ")}) — billed at pharmacy, not shown here.
        </p>
      )}

      {!charges.finalized && !isReduction && (
        <div className="mt-3 text-sm">
          <p className="mb-1 text-right text-navy/70">{isRefinalize ? "Additional payment now:" : "Payment received:"}</p>
          <div className="flex items-center justify-end gap-4">
            <label className="flex items-center gap-1">
              <input type="radio" name="paymentChoice" checked={paymentChoice === "full"} onChange={() => setPaymentChoice("full")} />
              Full amount
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" name="paymentChoice" checked={paymentChoice === "partial"} onChange={() => setPaymentChoice("partial")} />
              Partial
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" name="paymentChoice" checked={paymentChoice === "not-yet"} onChange={() => setPaymentChoice("not-yet")} />
              Not yet
            </label>
          </div>
          {paymentChoice === "partial" && (
            <div className="mt-2 flex items-center justify-end gap-2">
              <label htmlFor="chargesPartialAmount" className="text-navy/70">
                Amount received now
              </label>
              <input
                id="chargesPartialAmount"
                type="number"
                min="0"
                step="0.01"
                value={partialAmount}
                onChange={(e) => setPartialAmount(e.target.value)}
                className="w-28 rounded border border-line px-2 py-1 text-right"
              />
            </div>
          )}
        </div>
      )}
      {!charges.finalized && isReduction && (
        <p className="mt-3 text-right text-xs text-navy/60">The revised total is lower than before — nothing new will be collected on this finalize.</p>
      )}

      <div className="mt-4 flex gap-3">
        {!charges.finalized ? (
          <>
            <button onClick={handleSave} disabled={saving} className="rounded-md border border-line px-4 py-2 text-sm font-semibold text-navy disabled:opacity-50">
              Save draft
            </button>
            <button onClick={handleFinalize} disabled={saving || !canFinalize} className="rounded-md bg-blue px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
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
            <button onClick={handleReopen} disabled={reopening} className="rounded-md border border-red-300 px-4 py-2 text-sm font-semibold text-red-700 disabled:cursor-wait disabled:opacity-60">
              {reopening ? "Reopening…" : "Reopen charges"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
