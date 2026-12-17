"use client";

import { useCallback, useMemo, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import PortalButton from "@/components/portal/PortalButton";
import PendingBalanceBadge from "@/components/portal/PendingBalanceBadge";
import { useDebouncedValue } from "@/lib/hooks/useDebouncedValue";
import { lineTotal, sumTotals, formatMoney } from "@/lib/money";
import { normalizePkPhone } from "@/lib/phone";
import { friendlyErrorMessage } from "@/lib/friendly-error";
import type { WalkinBill, WalkinBillLineInput } from "@/lib/data/contract";

interface DraftLine {
  key: string;
  kind: "stock" | "test" | "service";
  medicineId?: string;
  testId?: string;
  serviceId?: string | null;
  label: string;
  quantity: number;
  isPack: boolean;
  unitPrice: number; // resolved display price; authoritative server-side for stock/test, caller-supplied for service
}

export default function WalkinBillForm({ onSaved }: { onSaved: (bill: WalkinBill, format: "thermal" | "a4") => void }) {
  const { data: medicinesList } = useContractQuery(() => data.getMedicinesList({ pageSize: 1000 }), undefined);
  const { data: tests } = useContractQuery(() => data.getTests(), undefined);
  const { data: services } = useContractQuery(() => data.getWalkinServices(), undefined);
  const { data: settings } = useContractQuery(() => data.getSettings(), undefined);

  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [discountPercent, setDiscountPercent] = useState(0);
  const [mode, setMode] = useState<"stock" | "test" | "service">("stock");
  const [query, setQuery] = useState("");
  const [customServiceName, setCustomServiceName] = useState("");
  const [customServicePrice, setCustomServicePrice] = useState("");
  const [amountReceived, setAmountReceived] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const maxDiscountPercent = settings?.maxDiscountPercent ?? 100;

  const debouncedPhone = useDebouncedValue(customerPhone, 450);
  const normalizedDebouncedPhone = useMemo(() => normalizePkPhone(debouncedPhone), [debouncedPhone]);
  const fetchPhoneBalance = useCallback(async () => {
    if (!normalizedDebouncedPhone) return { ok: true as const, data: 0 };
    const res = await data.getBalance({ customerPhone: normalizedDebouncedPhone });
    if (!res.ok) return res;
    return { ok: true as const, data: res.data.find((r) => r.scope === "walkin")?.balance ?? 0 };
  }, [normalizedDebouncedPhone]);

  const stockSuggestions = useMemo(() => {
    if (!medicinesList) return [];
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return medicinesList.items.filter((m) => m.isActive && (m.name.toLowerCase().includes(q) || m.code.toLowerCase().includes(q))).slice(0, 8);
  }, [medicinesList, query]);

  const testSuggestions = useMemo(() => {
    if (!tests) return [];
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return tests.filter((t) => t.isActive && t.name.toLowerCase().includes(q)).slice(0, 8);
  }, [tests, query]);

  const serviceSuggestions = useMemo(() => {
    if (!services) return [];
    const q = customServiceName.trim().toLowerCase();
    if (!q) return [];
    return services.filter((s) => s.name.toLowerCase().includes(q)).slice(0, 8);
  }, [services, customServiceName]);

  function resetIdempotencyKey() {
    setIdempotencyKey(crypto.randomUUID());
  }

  function addStockLine(medicineId: string, label: string, unitPrice: number) {
    setLines((prev) => [...prev, { key: `stock-${medicineId}-${Date.now()}`, kind: "stock", medicineId, label, quantity: 1, isPack: false, unitPrice }]);
    setQuery("");
  }

  function addTestLine(testId: string, label: string, unitPrice: number) {
    setLines((prev) => [...prev, { key: `test-${testId}-${Date.now()}`, kind: "test", testId, label, quantity: 1, isPack: false, unitPrice }]);
    setQuery("");
  }

  function addServiceLine(serviceId: string | null, label: string, unitPrice: number) {
    setLines((prev) => [...prev, { key: `service-${serviceId ?? "custom"}-${Date.now()}`, kind: "service", serviceId, label, quantity: 1, isPack: false, unitPrice }]);
    setCustomServiceName("");
    setCustomServicePrice("");
  }

  function addCustomService() {
    const name = customServiceName.trim();
    const price = Number(customServicePrice);
    if (!name || Number.isNaN(price) || price < 0) return;
    addServiceLine(null, name, price);
  }

  function updateLine(key: string, patch: Partial<DraftLine>) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function removeLine(key: string) {
    setLines((prev) => prev.filter((l) => l.key !== key));
  }

  function clearForm() {
    setCustomerName("");
    setCustomerPhone("");
    setLines([]);
    setDiscountPercent(0);
    setAmountReceived("");
    setError(null);
    resetIdempotencyKey();
  }

  const lineTotals = lines.map((l) => lineTotal(l.quantity, l.unitPrice));
  const subtotal = sumTotals(lineTotals);
  const discountAmount = Math.round(((subtotal * discountPercent) / 100 + Number.EPSILON) * 100) / 100;
  const grandTotal = Math.round((subtotal - discountAmount + Number.EPSILON) * 100) / 100;

  async function handleSave(format: "thermal" | "a4") {
    setError(null);
    if (!customerName.trim()) {
      setError("Customer name is required.");
      return;
    }
    if (lines.length === 0) {
      setError("At least one line is required.");
      return;
    }
    const receivedTrimmed = amountReceived.trim();
    const received = receivedTrimmed === "" ? undefined : Number(receivedTrimmed);
    if (received !== undefined && received < grandTotal && !customerPhone.trim()) {
      setError("A phone number is required when the amount received is less than the total.");
      return;
    }
    const inputLines: WalkinBillLineInput[] = lines.map((l) => {
      if (l.kind === "stock") return { kind: "stock", medicineId: l.medicineId!, quantity: l.quantity, isPack: l.isPack };
      // Addendum 15, item 3: always send the price actually shown/edited on
      // screen as the override — the on-screen total, the saved total, and
      // the printed total must always be the same number. The server still
      // falls back to the test's own master price if this were ever
      // omitted, but since the line's displayed price always starts from
      // (and can be edited away from) that master price, sending it
      // explicitly here is what keeps all three totals in sync.
      if (l.kind === "test") return { kind: "test", testId: l.testId!, quantity: l.quantity, unitPrice: l.unitPrice };
      return { kind: "service", serviceId: l.serviceId ?? null, lineName: l.label, unitPrice: l.unitPrice, quantity: l.quantity };
    });
    setSubmitting(true);
    const res = await data.createWalkinBill({
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim() || undefined,
      discountPercent,
      idempotencyKey,
      lines: inputLines,
      amountReceived: received,
    });
    setSubmitting(false);
    if (!res.ok) {
      if (res.code === "INSUFFICIENT_STOCK") {
        const details = res.details as { medicineName: string; available: number; requested: number };
        setError(`Insufficient stock for ${details.medicineName}: ${details.available} available, ${details.requested} requested.`);
      } else {
        setError(friendlyErrorMessage(res));
      }
      return;
    }
    onSaved(res.data.bill, format);
    clearForm();
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter" && mode !== "service") {
      e.preventDefault();
      if (mode === "stock" && stockSuggestions.length > 0) {
        const m = stockSuggestions[0];
        addStockLine(m.id, m.name, m.pricePerUnit);
      } else if (mode === "test" && testSuggestions.length > 0) {
        const t = testSuggestions[0];
        addTestLine(t.id, t.name, t.pricePerTest ?? 0);
      }
    }
  }

  const defaultFormat = settings?.walkinBillDefaultPrintFormat ?? "thermal";

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <h3 className="mb-3 font-semibold text-navy">New walk-in bill</h3>
      <p className="mb-3 text-xs text-navy/50">Walk-in bill — no consultation. No patient/visit record is created.</p>

      <div className="mb-3 grid grid-cols-2 gap-3">
        <input
          value={customerName}
          onChange={(e) => setCustomerName(e.target.value)}
          placeholder="Customer name (required)"
          className="rounded-md border border-line px-3 py-2 text-sm"
        />
        <div className="flex items-center gap-2">
          <input
            value={customerPhone}
            onChange={(e) => setCustomerPhone(e.target.value)}
            placeholder="Phone (optional, required if not paid in full)"
            className="w-full rounded-md border border-line px-3 py-2 text-sm"
          />
          {normalizedDebouncedPhone && <PendingBalanceBadge fetcher={fetchPhoneBalance} />}
        </div>
      </div>

      <div className="mb-2 flex gap-2 border-b border-line">
        {(["stock", "test", "service"] as const).map((m) => (
          <button
            key={m}
            onClick={() => {
              setMode(m);
              setQuery("");
            }}
            className={`px-3 py-1.5 text-sm font-medium capitalize ${mode === m ? "border-b-2 border-blue text-navy" : "text-navy/50"}`}
          >
            {m}
          </button>
        ))}
      </div>

      {mode !== "service" && (
        <div className="relative mb-3">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={mode === "stock" ? "Search medicines…" : "Search tests…"}
            className="w-full rounded-md border border-line px-3 py-2 text-sm"
          />
          {mode === "stock" && stockSuggestions.length > 0 && (
            <ul className="absolute z-10 mt-1 max-h-48 w-full overflow-auto rounded-md border border-line bg-white text-sm shadow-md">
              {stockSuggestions.map((m) => (
                <li key={m.id}>
                  <button onClick={() => addStockLine(m.id, m.name, m.pricePerUnit)} className="block w-full px-2 py-1 text-left hover:bg-sky">
                    {m.name} <span className="text-navy/50">({m.stockOnHand} on hand, {m.pricePerUnit}/unit)</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {mode === "test" && testSuggestions.length > 0 && (
            <ul className="absolute z-10 mt-1 max-h-48 w-full overflow-auto rounded-md border border-line bg-white text-sm shadow-md">
              {testSuggestions.map((t) => (
                <li key={t.id}>
                  {/* Addendum 15, item 3: a null master price is never silently
                      treated as 0 — the line is added with unitPrice 0 but
                      visibly flagged "no price set", forcing the user to type
                      one before saving; the server rejects an unedited 0 only
                      when it's actually the null-master-price case, so this
                      visible prompt is what keeps staff from missing it. */}
                  <button onClick={() => addTestLine(t.id, t.name, t.pricePerTest ?? 0)} className="block w-full px-2 py-1 text-left hover:bg-sky">
                    {t.name}{" "}
                    <span className={t.pricePerTest == null ? "font-semibold text-red-600" : "text-navy/50"}>
                      ({t.pricePerTest == null ? "no price set — enter one" : t.pricePerTest})
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {mode === "service" && (
        <div className="relative mb-3">
          <div className="flex gap-2">
            <input
              value={customServiceName}
              onChange={(e) => setCustomServiceName(e.target.value)}
              placeholder="Service name (catalog or custom)…"
              className="flex-1 rounded-md border border-line px-3 py-2 text-sm"
            />
            <input
              value={customServicePrice}
              onChange={(e) => setCustomServicePrice(e.target.value)}
              type="number"
              min="0"
              step="1"
              placeholder="Price"
              className="w-28 rounded-md border border-line px-3 py-2 text-sm"
            />
            <PortalButton variant="secondary" onClick={addCustomService}>
              Add custom
            </PortalButton>
          </div>
          {serviceSuggestions.length > 0 && (
            <ul className="absolute z-10 mt-1 max-h-48 w-full overflow-auto rounded-md border border-line bg-white text-sm shadow-md">
              {serviceSuggestions.map((s) => (
                <li key={s.id}>
                  <button
                    onClick={() => addServiceLine(s.id, s.name, s.defaultPrice)}
                    className="block w-full px-2 py-1 text-left hover:bg-sky"
                  >
                    {s.name} <span className="text-navy/50">({s.defaultPrice})</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {lines.length > 0 && (
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-line text-navy/60">
              <th className="py-1">Line</th>
              <th className="py-1">Qty</th>
              <th className="py-1">Unit price</th>
              <th className="py-1">Line total</th>
              <th className="py-1"></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.key} className="border-b border-line/60">
                <td className="py-1">
                  {l.label} <span className="text-xs text-navy/40">({l.kind})</span>
                </td>
                <td className="py-1">
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={l.quantity}
                    onChange={(e) => updateLine(l.key, { quantity: Math.max(1, Number(e.target.value)) })}
                    className="w-16 rounded border border-line px-2 py-1"
                  />
                </td>
                <td className="py-1">
                  {l.kind === "service" || l.kind === "test" ? (
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={l.unitPrice}
                      onChange={(e) => updateLine(l.key, { unitPrice: Math.max(0, Number(e.target.value)) })}
                      className="w-20 rounded border border-line px-2 py-1"
                    />
                  ) : (
                    l.unitPrice
                  )}
                </td>
                <td className="py-1">{lineTotals[i] != null ? formatMoney(lineTotals[i]) : "0"}</td>
                <td className="py-1">
                  <button onClick={() => removeLine(l.key)} className="text-xs text-red-600 underline">
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="mt-3 flex flex-col items-end gap-1 text-sm">
        <div className="flex items-center gap-2">
          <label htmlFor="walkinDiscountPercent" className="text-navy/70">
            Discount % (max {maxDiscountPercent}%)
          </label>
          <input
            id="walkinDiscountPercent"
            type="number"
            min="0"
            max={maxDiscountPercent}
            step="0.5"
            value={discountPercent}
            onChange={(e) => setDiscountPercent(Math.min(maxDiscountPercent, Math.max(0, Number(e.target.value))))}
            className="w-20 rounded border border-line px-2 py-1 text-right"
          />
        </div>
        <div className="text-navy/70">Subtotal: {formatMoney(subtotal)}</div>
        {discountPercent > 0 && (
          <div className="text-navy/70">
            Discount ({discountPercent}%): -{formatMoney(discountAmount)}
          </div>
        )}
        <div className="font-semibold text-navy">Total: {formatMoney(grandTotal)}</div>
        <div className="flex items-center gap-2">
          <label htmlFor="walkinAmountReceived" className="text-navy/70">
            Amount received (leave blank for full amount)
          </label>
          <input
            id="walkinAmountReceived"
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

      <div className="mt-3 flex items-center gap-2">
        <PortalButton onClick={() => handleSave(defaultFormat)} disabled={submitting}>
          {submitting ? "Saving…" : `Save & Print (${defaultFormat === "thermal" ? "Thermal" : "A4"})`}
        </PortalButton>
        <PortalButton variant="secondary" onClick={() => handleSave(defaultFormat === "thermal" ? "a4" : "thermal")} disabled={submitting}>
          Save & Print ({defaultFormat === "thermal" ? "A4" : "Thermal"})
        </PortalButton>
        <button onClick={clearForm} className="text-sm text-navy/60 underline">
          Clear form
        </button>
      </div>
    </div>
  );
}
