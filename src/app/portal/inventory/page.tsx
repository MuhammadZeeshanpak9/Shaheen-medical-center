"use client";

import { useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import { useCurrentUser } from "@/lib/data/hooks";
import PortalButton from "@/components/portal/PortalButton";
import type { Medicine } from "@/lib/data/contract";

export default function InventoryPage() {
  const { data: user } = useCurrentUser();
  const [query, setQuery] = useState("");
  const { data: result, refetch } = useContractQuery(() => data.searchMedicines(query, { pageSize: 100 }), undefined);
  const [stockInTarget, setStockInTarget] = useState<Medicine | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<Medicine | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleStockIn(formData: FormData) {
    if (!stockInTarget) return;
    setError(null);
    const res = await data.stockIn(
      stockInTarget.id,
      Number(formData.get("quantity")),
      formData.get("unit") === "pack",
      Number(formData.get("pricePerUnit")),
    );
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setStockInTarget(null);
    refetch();
  }

  async function handleAdjust(formData: FormData) {
    if (!adjustTarget) return;
    setError(null);
    const delta = Number(formData.get("delta"));
    const reason = String(formData.get("reason"));
    if (!confirm(`Adjust ${adjustTarget.name} stock by ${delta} base units? Reason: ${reason}`)) return;
    const res = await data.adjustStock(adjustTarget.id, delta, reason);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setAdjustTarget(null);
    refetch();
  }

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="mb-4 font-display text-xl font-semibold text-navy">Inventory</h1>

      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search medicine…"
        className="mb-4 w-full rounded-md border border-line px-3 py-2 text-sm"
      />

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}

      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-line text-navy/60">
            <th className="py-2">Medicine</th>
            <th className="py-2">Company</th>
            <th className="py-2">Stock (units)</th>
            <th className="py-2">Price/unit</th>
            <th className="py-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          {result?.items.map((m) => (
            <tr key={m.id} className="border-b border-line/60">
              <td className="py-2">{m.name}</td>
              <td className="py-2">{m.company}</td>
              <td className="py-2">{m.stockOnHand}</td>
              <td className="py-2">{m.pricePerUnit}</td>
              <td className="flex gap-2 py-2">
                <button onClick={() => setStockInTarget(m)} className="text-blue underline">
                  Stock in
                </button>
                {user?.role === "admin" && (
                  <button onClick={() => setAdjustTarget(m)} className="text-red-600 underline">
                    Adjust stock
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {stockInTarget && (
        <div className="mt-6 rounded-md border border-line bg-white p-4">
          <h3 className="mb-3 font-semibold text-navy">Stock in — {stockInTarget.name}</h3>
          <form action={handleStockIn} className="grid grid-cols-2 gap-3">
            <input name="quantity" type="number" min="1" step="1" placeholder="Quantity" required className="rounded-md border border-line px-3 py-2 text-sm" />
            <select name="unit" className="rounded-md border border-line px-3 py-2 text-sm">
              <option value="unit">units</option>
              <option value="pack">packs</option>
            </select>
            <input
              name="pricePerUnit"
              type="number"
              min="0.01"
              step="0.01"
              placeholder="New price per unit"
              required
              className="col-span-2 rounded-md border border-line px-3 py-2 text-sm"
            />
            <div className="col-span-2 flex gap-2">
              <PortalButton type="submit">Confirm stock in</PortalButton>
              <PortalButton type="button" variant="secondary" onClick={() => setStockInTarget(null)}>
                Cancel
              </PortalButton>
            </div>
          </form>
        </div>
      )}

      {adjustTarget && (
        <div className="mt-6 rounded-md border border-red-300 bg-red-50 p-4">
          <h3 className="mb-3 font-semibold text-navy">Adjust stock — {adjustTarget.name}</h3>
          <form action={handleAdjust} className="grid grid-cols-2 gap-3">
            <input name="delta" type="number" step="1" placeholder="Delta (base units, +/-)" required className="rounded-md border border-line px-3 py-2 text-sm" />
            <input name="reason" placeholder="Reason (required)" required className="rounded-md border border-line px-3 py-2 text-sm" />
            <div className="col-span-2 flex gap-2">
              <PortalButton type="submit" variant="danger">
                Confirm adjustment
              </PortalButton>
              <PortalButton type="button" variant="secondary" onClick={() => setAdjustTarget(null)}>
                Cancel
              </PortalButton>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
