"use client";

import { useMemo, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import PortalButton from "@/components/portal/PortalButton";
import type { WalkinServiceCatalogItem } from "@/lib/data/contract";

export default function AdminWalkinServicesPage() {
  const { data: items, refetch } = useContractQuery(() => data.getWalkinServices(true), undefined);
  const [newName, setNewName] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const filteredItems = useMemo(() => {
    if (!items) return items;
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.name.toLowerCase().includes(q));
  }, [items, search]);

  async function handleAdd() {
    if (!newName.trim() || newPrice === "") return;
    const res = await data.createWalkinService(newName.trim(), Number(newPrice));
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNewName("");
    setNewPrice("");
    setError(null);
    refetch();
  }

  async function handleRename(item: WalkinServiceCatalogItem) {
    const name = prompt("New name:", item.name);
    if (!name) return;
    const res = await data.renameWalkinService(item.id, name);
    if (!res.ok) setError(res.message);
    refetch();
  }

  async function handleReprice(item: WalkinServiceCatalogItem) {
    const price = prompt("New default price:", String(item.defaultPrice));
    if (price === null || price.trim() === "") return;
    const res = await data.repriceWalkinService(item.id, Number(price));
    if (!res.ok) setError(res.message);
    refetch();
  }

  async function handleDeactivate(item: WalkinServiceCatalogItem) {
    if (!confirm(`Deactivate "${item.name}"? It will no longer be selectable on a new walk-in bill, but past bills are unaffected.`)) return;
    await data.deactivateWalkinService(item.id);
    refetch();
  }

  async function handleReactivate(item: WalkinServiceCatalogItem) {
    await data.reactivateWalkinService(item.id);
    refetch();
  }

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-4 font-display text-xl font-semibold text-navy">Walk-in services</h1>
      <p className="mb-4 text-sm text-navy/60">
        Catalog of services pharmacy can pick from a type-ahead when adding a &quot;service&quot; line to a walk-in bill (e.g. wound
        dressing, BP check). Pharmacy can still type a one-off custom service name directly on the bill — this catalog just prefills a
        price for common ones, and the prefilled price stays editable per bill.
      </p>

      <div className="mb-3 flex gap-2">
        <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New service name" className="flex-1 rounded-md border border-line px-3 py-2 text-sm" />
        <input
          value={newPrice}
          onChange={(e) => setNewPrice(e.target.value)}
          type="number"
          min="0"
          step="1"
          placeholder="Default price"
          className="w-36 rounded-md border border-line px-3 py-2 text-sm"
        />
        <PortalButton onClick={handleAdd}>Add</PortalButton>
      </div>
      {error && <p className="mb-2 text-sm text-red-600">{error}</p>}
      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search…" className="mb-2 w-full rounded-md border border-line px-3 py-2 text-sm" />
      <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-md border border-line bg-white">
        {filteredItems?.length === 0 && <li className="px-3 py-2 text-sm text-navy/40">No matches.</li>}
        {filteredItems?.map((item) => (
          <li key={item.id} className={`flex items-center justify-between px-3 py-2 text-sm ${!item.isActive ? "opacity-50" : ""}`}>
            <span>
              {item.name} {!item.isActive && <span className="text-xs text-navy/40">(deactivated)</span>} — default price: {item.defaultPrice}
            </span>
            <span className="flex gap-2">
              {item.isActive ? (
                <>
                  <button onClick={() => handleRename(item)} className="text-blue underline">
                    Rename
                  </button>
                  <button onClick={() => handleReprice(item)} className="text-blue underline">
                    Reprice
                  </button>
                  <button onClick={() => handleDeactivate(item)} className="text-red-600 underline">
                    Deactivate
                  </button>
                </>
              ) : (
                <button onClick={() => handleReactivate(item)} className="text-blue underline">
                  Reactivate
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
