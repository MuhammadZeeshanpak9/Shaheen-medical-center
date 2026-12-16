"use client";

import { useMemo, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import PortalButton from "@/components/portal/PortalButton";
import type { ListItem, Medicine, Result } from "@/lib/data/contract";

type ListType = "symptom" | "diagnosis" | "test" | "medicine";

const tabs: Array<{ key: ListType; label: string }> = [
  { key: "symptom", label: "Symptoms" },
  { key: "diagnosis", label: "Diagnoses" },
  { key: "test", label: "Tests" },
  { key: "medicine", label: "Medicines" },
];

function SimpleListPanel({ listType, fetcher }: { listType: ListType; fetcher: () => Promise<Result<ListItem[]>> }) {
  const { data: items, refetch } = useContractQuery(fetcher, undefined);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const filteredItems = useMemo(() => {
    if (!items) return items;
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.name.toLowerCase().includes(q));
  }, [items, search]);

  async function handleAdd() {
    if (!newName.trim()) return;
    const res = await data.addListItem(listType, newName.trim());
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNewName("");
    setError(null);
    refetch();
  }

  async function handleRename(item: ListItem) {
    const name = prompt("New name:", item.name);
    if (!name) return;
    await data.renameListItem(listType, item.id, name);
    refetch();
  }

  async function handleDeactivate(item: ListItem) {
    if (!confirm(`Deactivate "${item.name}"? It will no longer be selectable, but history is preserved.`)) return;
    await data.deactivateListItem(listType, item.id);
    refetch();
  }

  return (
    <div>
      <div className="mb-3 flex gap-2">
        <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New item name" className="flex-1 rounded-md border border-line px-3 py-2 text-sm" />
        <PortalButton onClick={handleAdd}>Add</PortalButton>
      </div>
      {error && <p className="mb-2 text-sm text-red-600">{error}</p>}
      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search…"
        className="mb-2 w-full rounded-md border border-line px-3 py-2 text-sm"
      />
      <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-md border border-line bg-white">
        {filteredItems?.length === 0 && <li className="px-3 py-2 text-sm text-navy/40">No matches.</li>}
        {filteredItems?.map((item) => (
          <li key={item.id} className={`flex items-center justify-between px-3 py-2 text-sm ${!item.isActive ? "opacity-50" : ""}`}>
            <span>
              {item.name} {!item.isActive && <span className="text-xs text-navy/40">(deactivated)</span>}
            </span>
            {item.isActive && (
              <span className="flex gap-2">
                <button onClick={() => handleRename(item)} className="text-blue underline">
                  Rename
                </button>
                <button onClick={() => handleDeactivate(item)} className="text-red-600 underline">
                  Deactivate
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function TestsPanel() {
  const { data: items, refetch } = useContractQuery(() => data.getTests(), undefined);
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
    if (!newName.trim()) return;
    const res = await data.addListItem("test", newName.trim(), newPrice === "" ? null : Number(newPrice));
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setNewName("");
    setNewPrice("");
    setError(null);
    refetch();
  }

  async function handleRename(item: ListItem) {
    const name = prompt("New name:", item.name);
    if (!name) return;
    await data.renameListItem("test", item.id, name);
    refetch();
  }

  async function handlePriceChange(item: ListItem) {
    const price = prompt("Price per test (leave blank to clear — reception will enter it manually):", item.pricePerTest != null ? String(item.pricePerTest) : "");
    if (price === null) return;
    await data.updateTestPrice(item.id, price.trim() === "" ? null : Number(price));
    refetch();
  }

  async function handleDeactivate(item: ListItem) {
    if (!confirm(`Deactivate "${item.name}"? It will no longer be selectable, but history is preserved.`)) return;
    await data.deactivateListItem("test", item.id);
    refetch();
  }

  return (
    <div>
      <div className="mb-3 flex gap-2">
        <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New test name" className="flex-1 rounded-md border border-line px-3 py-2 text-sm" />
        <input
          value={newPrice}
          onChange={(e) => setNewPrice(e.target.value)}
          type="number"
          min="0"
          placeholder="Price (optional)"
          className="w-36 rounded-md border border-line px-3 py-2 text-sm"
        />
        <PortalButton onClick={handleAdd}>Add</PortalButton>
      </div>
      {error && <p className="mb-2 text-sm text-red-600">{error}</p>}
      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search…"
        className="mb-2 w-full rounded-md border border-line px-3 py-2 text-sm"
      />
      <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-md border border-line bg-white">
        {filteredItems?.length === 0 && <li className="px-3 py-2 text-sm text-navy/40">No matches.</li>}
        {filteredItems?.map((item) => (
          <li key={item.id} className={`flex items-center justify-between px-3 py-2 text-sm ${!item.isActive ? "opacity-50" : ""}`}>
            <span>
              {item.name} {!item.isActive && <span className="text-xs text-navy/40">(deactivated)</span>} —{" "}
              {item.pricePerTest != null ? `price: ${item.pricePerTest}` : "no price set (reception enters manually)"}
            </span>
            {item.isActive && (
              <span className="flex gap-2">
                <button onClick={() => handleRename(item)} className="text-blue underline">
                  Rename
                </button>
                <button onClick={() => handlePriceChange(item)} className="text-blue underline">
                  Set price
                </button>
                <button onClick={() => handleDeactivate(item)} className="text-red-600 underline">
                  Deactivate
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function MedicinesPanel() {
  const { data: result, refetch } = useContractQuery(() => data.getMedicinesList({ pageSize: 200 }), undefined);
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const filteredItems = useMemo(() => {
    if (!result) return undefined;
    const q = search.trim().toLowerCase();
    if (!q) return result.items;
    return result.items.filter((m) => m.name.toLowerCase().includes(q) || m.company?.toLowerCase().includes(q) || m.code.toLowerCase().includes(q));
  }, [result, search]);

  async function handleCreate(formData: FormData) {
    setError(null);
    const res = await data.createMedicine({
      name: String(formData.get("name")),
      company: String(formData.get("company") || "") || undefined,
      unitsPerPack: Number(formData.get("unitsPerPack")),
      pricePerUnit: Number(formData.get("pricePerUnit")),
    });
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setShowCreate(false);
    refetch();
  }

  async function handleRename(m: Medicine) {
    const name = prompt("New name:", m.name);
    if (!name) return;
    await data.renameListItem("medicine", m.id, name);
    refetch();
  }

  async function handleDeactivate(m: Medicine) {
    if (!confirm(`Deactivate "${m.name}"?`)) return;
    await data.deactivateListItem("medicine", m.id);
    refetch();
  }

  return (
    <div>
      <div className="mb-3">
        <PortalButton onClick={() => setShowCreate((v) => !v)}>{showCreate ? "Cancel" : "Add medicine"}</PortalButton>
      </div>
      {showCreate && (
        <form action={handleCreate} className="mb-4 grid grid-cols-2 gap-3 rounded-md border border-line bg-white p-4">
          <input name="name" placeholder="Name" required className="rounded-md border border-line px-3 py-2 text-sm" />
          <input name="company" placeholder="Company (optional)" className="rounded-md border border-line px-3 py-2 text-sm" />
          <input name="unitsPerPack" type="number" min="1" placeholder="Units per pack" required className="rounded-md border border-line px-3 py-2 text-sm" />
          <input name="pricePerUnit" type="number" min="0.01" step="0.01" placeholder="Initial price per unit" required className="rounded-md border border-line px-3 py-2 text-sm" />
          {error && <p className="col-span-2 text-sm text-red-600">{error}</p>}
          <PortalButton type="submit" className="col-span-2">
            Create (stock starts at 0 — use Inventory &gt; Stock in to add stock)
          </PortalButton>
        </form>
      )}
      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search by name, company, or code…"
        className="mb-2 w-full rounded-md border border-line px-3 py-2 text-sm"
      />
      <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-md border border-line bg-white">
        {filteredItems?.length === 0 && <li className="px-3 py-2 text-sm text-navy/40">No matches.</li>}
        {filteredItems?.map((m) => (
          <li key={m.id} className={`flex items-center justify-between px-3 py-2 text-sm ${!m.isActive ? "opacity-50" : ""}`}>
            <span>
              {m.name} {m.company && `(${m.company})`} — stock: {m.stockOnHand}, price: {m.pricePerUnit}
            </span>
            {m.isActive && (
              <span className="flex gap-2">
                <button onClick={() => handleRename(m)} className="text-blue underline">
                  Rename
                </button>
                <button onClick={() => handleDeactivate(m)} className="text-red-600 underline">
                  Deactivate
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function AdminListsPage() {
  const [tab, setTab] = useState<ListType>("symptom");

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-4 font-display text-xl font-semibold text-navy">Lists</h1>
      <div className="mb-4 flex gap-2 border-b border-line">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-3 py-2 text-sm font-medium ${tab === t.key ? "border-b-2 border-blue text-navy" : "text-navy/50"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "symptom" && <SimpleListPanel listType="symptom" fetcher={() => data.getSymptoms()} />}
      {tab === "diagnosis" && <SimpleListPanel listType="diagnosis" fetcher={() => data.getDiagnoses()} />}
      {tab === "test" && <TestsPanel />}
      {tab === "medicine" && <MedicinesPanel />}
    </div>
  );
}
