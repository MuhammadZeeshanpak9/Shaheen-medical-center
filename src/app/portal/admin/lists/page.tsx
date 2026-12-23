"use client";

import { useMemo, useState } from "react";
import { data } from "@/lib/data";
import { useContractQuery } from "@/lib/data/mock/useContractQuery";
import PortalButton from "@/components/portal/PortalButton";
import CsvImportTool, { type CsvPreviewRow } from "@/components/portal/admin/CsvImportTool";
import type { ListItem, Medicine, Result } from "@/lib/data/contract";

type ListType = "symptom" | "diagnosis" | "test" | "medicine";

/**
 * Addendum 23, Stage 1.5/D: replaces browser confirm()/prompt() in this
 * touched file with inline UI. Renders a one-line "rename to: [input] [Save] [Cancel]"
 * or "Deactivate X? [Confirm] [Cancel]" bar in place of the triggering button.
 */
function InlineRenamePrompt({ initialValue, onSubmit, onCancel }: { initialValue: string; onSubmit: (value: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initialValue);
  return (
    <span className="flex items-center gap-1">
      <input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="w-32 rounded border border-line px-1 py-0.5 text-xs"
      />
      <button
        onClick={() => {
          if (value.trim()) onSubmit(value.trim());
        }}
        className="text-blue underline"
      >
        Save
      </button>
      <button onClick={onCancel} className="text-navy/50 underline">
        Cancel
      </button>
    </span>
  );
}

function InlinePricePrompt({ initialValue, onSubmit, onCancel }: { initialValue: string; onSubmit: (value: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initialValue);
  return (
    <span className="flex items-center gap-1">
      <input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        type="number"
        min="0"
        step="0.01"
        placeholder="blank = clear"
        className="w-28 rounded border border-line px-1 py-0.5 text-xs"
      />
      <button onClick={() => onSubmit(value)} className="text-blue underline">
        Save
      </button>
      <button onClick={onCancel} className="text-navy/50 underline">
        Cancel
      </button>
    </span>
  );
}

function InlineConfirm({ message, onConfirm, onCancel }: { message: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <span className="flex items-center gap-1">
      <span className="text-xs text-navy/70">{message}</span>
      <button onClick={onConfirm} className="text-red-600 underline">
        Confirm
      </button>
      <button onClick={onCancel} className="text-navy/50 underline">
        Cancel
      </button>
    </span>
  );
}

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
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deactivatingId, setDeactivatingId] = useState<string | null>(null);

  const filteredItems = useMemo(() => {
    if (!items) return items;
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.name.toLowerCase().includes(q));
  }, [items, search]);

  const activeCount = items?.filter((i) => i.isActive).length ?? 0;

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

  async function handleRename(item: ListItem, name: string) {
    setRenamingId(null);
    await data.renameListItem(listType, item.id, name);
    refetch();
  }

  async function handleDeactivate(item: ListItem) {
    setDeactivatingId(null);
    await data.deactivateListItem(listType, item.id);
    refetch();
  }

  return (
    <div>
      <div className="mb-2 text-xs text-navy/50">{items ? `${activeCount} active` : ""}</div>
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
        {items?.length === 0 && <li className="px-3 py-2 text-sm text-navy/40">No items yet — add one above.</li>}
        {items && items.length > 0 && filteredItems?.length === 0 && <li className="px-3 py-2 text-sm text-navy/40">No matches.</li>}
        {filteredItems?.map((item) => (
          <li key={item.id} className={`flex items-center justify-between px-3 py-2 text-sm ${!item.isActive ? "opacity-50" : ""}`}>
            <span>
              {item.name} {!item.isActive && <span className="text-xs text-navy/40">(deactivated)</span>}
            </span>
            {item.isActive && renamingId === item.id && (
              <InlineRenamePrompt initialValue={item.name} onSubmit={(name) => handleRename(item, name)} onCancel={() => setRenamingId(null)} />
            )}
            {item.isActive && deactivatingId === item.id && (
              <InlineConfirm
                message={`Deactivate "${item.name}"? It will no longer be selectable, but history is preserved.`}
                onConfirm={() => handleDeactivate(item)}
                onCancel={() => setDeactivatingId(null)}
              />
            )}
            {item.isActive && renamingId !== item.id && deactivatingId !== item.id && (
              <span className="flex gap-2">
                <button onClick={() => setRenamingId(item.id)} className="text-blue underline">
                  Rename
                </button>
                <button onClick={() => setDeactivatingId(item.id)} className="text-red-600 underline">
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

interface ImportTestRow {
  name: string;
  code?: string;
  pricePerTest?: number;
}

function TestsPanel() {
  const { data: items, refetch } = useContractQuery(() => data.getTests(), undefined);
  const [newName, setNewName] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [pricingId, setPricingId] = useState<string | null>(null);
  const [deactivatingId, setDeactivatingId] = useState<string | null>(null);
  const [showCsvTool, setShowCsvTool] = useState(false);

  const filteredItems = useMemo(() => {
    if (!items) return items;
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.name.toLowerCase().includes(q));
  }, [items, search]);

  const activeCount = items?.filter((i) => i.isActive).length ?? 0;

  // Amendment F1: match an existing test by code if given, else by
  // case-insensitive trimmed name; a match's price only updates if the CSV
  // gives a DIFFERENT price (reported in the preview); a non-match inserts.
  // In-file duplicates (by code, or by name when no code given) are
  // rejected up front as a single fileError, same pattern as the pack-size
  // tool's duplicate-code guard.
  function validateTestsCsv(records: Array<Record<string, string>>): { rows: ImportTestRow[]; preview: CsvPreviewRow[]; fileError?: string } {
    const byCode = new Map((items ?? []).map((t) => [t.code, t]));
    const byName = new Map((items ?? []).map((t) => [t.name.toLowerCase(), t]));
    const rows: ImportTestRow[] = [];
    const preview: CsvPreviewRow[] = [];
    const seenCodes = new Set<string>();
    const seenNames = new Set<string>();

    for (const [i, rec] of records.entries()) {
      const rowNum = i + 2;
      const name = (rec.name ?? "").trim();
      const code = (rec.code ?? "").trim() || undefined;
      const priceRaw = (rec.price_per_test ?? "").trim();

      if (!name) {
        preview.push({ label: `Row ${rowNum}`, outcome: "rejected", reason: "missing name" });
        continue;
      }
      if (code) {
        if (seenCodes.has(code)) return { rows: [], preview: [], fileError: `Duplicate code in file: ${code} (row ${rowNum})` };
        seenCodes.add(code);
      } else {
        const key = name.toLowerCase();
        if (seenNames.has(key)) return { rows: [], preview: [], fileError: `Duplicate name in file: ${name} (row ${rowNum})` };
        seenNames.add(key);
      }

      let pricePerTest: number | undefined;
      if (priceRaw !== "") {
        const n = Number(priceRaw);
        if (!Number.isFinite(n) || n < 0 || Math.round(n * 100) !== n * 100) {
          preview.push({ label: `${name}`, outcome: "rejected", reason: "price_per_test must be >= 0 with at most 2 decimals" });
          continue;
        }
        pricePerTest = n;
      }

      const existing = code ? byCode.get(code) : byName.get(name.toLowerCase());
      if (!existing) {
        rows.push({ name, code, pricePerTest });
        preview.push({ label: `${name}${code ? ` (${code})` : ""}: new test${pricePerTest !== undefined ? ` @ ${pricePerTest}` : ""}`, outcome: "will-update" });
      } else if (pricePerTest !== undefined && pricePerTest !== existing.pricePerTest) {
        rows.push({ name, code: existing.code, pricePerTest });
        preview.push({ label: `${existing.name} (${existing.code}): price ${existing.pricePerTest ?? "none"} -> ${pricePerTest}`, outcome: "will-update" });
      } else {
        preview.push({ label: `${existing.name} (${existing.code})`, outcome: "unchanged", reason: "same as current" });
      }
    }

    return { rows, preview };
  }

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

  async function handleRename(item: ListItem, name: string) {
    setRenamingId(null);
    await data.renameListItem("test", item.id, name);
    refetch();
  }

  async function handlePriceChange(item: ListItem, price: string) {
    setPricingId(null);
    await data.updateTestPrice(item.id, price.trim() === "" ? null : Number(price));
    refetch();
  }

  async function handleDeactivate(item: ListItem) {
    setDeactivatingId(null);
    await data.deactivateListItem("test", item.id);
    refetch();
  }

  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-xs text-navy/50">
        <span>{items ? `${activeCount} active` : ""}</span>
        <PortalButton variant="secondary" onClick={() => setShowCsvTool((v) => !v)}>
          {showCsvTool ? "Hide CSV tool" : "Import tests from CSV"}
        </PortalButton>
      </div>
      {showCsvTool && (
        <div className="mb-4">
          <CsvImportTool<ImportTestRow>
            title="Import tests from CSV"
            columnHelp={
              <>
                Accepts columns <code>name</code> (required), <code>price_per_test</code> (optional, ≥ 0, at most 2 decimals), and <code>code</code> (optional — a new
                code is generated automatically if left blank). A row matches an existing test by code if given, otherwise by name; a match&apos;s price is only
                updated if the CSV gives a different one. Unmatched rows are inserted as new tests. Never deletes or deactivates existing tests.
              </>
            }
            templateHref="/tests_import_template.csv"
            validate={validateTestsCsv}
            apply={(rows) => data.importTests(rows)}
            onApplied={() => refetch()}
          />
        </div>
      )}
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
        {items?.length === 0 && <li className="px-3 py-2 text-sm text-navy/40">No tests yet — add one or import a CSV.</li>}
        {items && items.length > 0 && filteredItems?.length === 0 && <li className="px-3 py-2 text-sm text-navy/40">No matches.</li>}
        {filteredItems?.map((item) => (
          <li key={item.id} className={`flex items-center justify-between px-3 py-2 text-sm ${!item.isActive ? "opacity-50" : ""}`}>
            <span>
              {item.name} {!item.isActive && <span className="text-xs text-navy/40">(deactivated)</span>} —{" "}
              {item.pricePerTest != null ? `price: ${item.pricePerTest}` : "no price set (pharmacy enters it at billing)"}
            </span>
            {item.isActive && renamingId === item.id && (
              <InlineRenamePrompt initialValue={item.name} onSubmit={(name) => handleRename(item, name)} onCancel={() => setRenamingId(null)} />
            )}
            {item.isActive && pricingId === item.id && (
              <InlinePricePrompt
                initialValue={item.pricePerTest != null ? String(item.pricePerTest) : ""}
                onSubmit={(price) => handlePriceChange(item, price)}
                onCancel={() => setPricingId(null)}
              />
            )}
            {item.isActive && deactivatingId === item.id && (
              <InlineConfirm
                message={`Deactivate "${item.name}"? It will no longer be selectable, but history is preserved.`}
                onConfirm={() => handleDeactivate(item)}
                onCancel={() => setDeactivatingId(null)}
              />
            )}
            {item.isActive && renamingId !== item.id && pricingId !== item.id && deactivatingId !== item.id && (
              <span className="flex gap-2">
                <button onClick={() => setRenamingId(item.id)} className="text-blue underline">
                  Rename
                </button>
                <button onClick={() => setPricingId(item.id)} className="text-blue underline">
                  Set price
                </button>
                <button onClick={() => setDeactivatingId(item.id)} className="text-red-600 underline">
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

interface PackSizeRow {
  code: string;
  unitsPerPack?: number;
  pricePerUnit?: number;
}

const BANNER_DISMISSED_KEY = "smc_pack_size_banner_dismissed";

function MedicinesPanel() {
  const { data: result, refetch } = useContractQuery(() => data.getMedicinesList({ pageSize: 200 }), undefined);
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [deactivatingId, setDeactivatingId] = useState<string | null>(null);
  const [showCsvTool, setShowCsvTool] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(() => typeof window !== "undefined" && window.localStorage.getItem(BANNER_DISMISSED_KEY) === "true");

  const filteredItems = useMemo(() => {
    if (!result) return undefined;
    const q = search.trim().toLowerCase();
    if (!q) return result.items;
    return result.items.filter((m) => m.name.toLowerCase().includes(q) || m.company?.toLowerCase().includes(q) || m.code.toLowerCase().includes(q));
  }, [result, search]);

  const hasUnsetPackSize = useMemo(() => (result?.items ?? []).some((m) => m.isActive && m.unitsPerPack === 1), [result]);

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

  async function handleRename(m: Medicine, name: string) {
    setRenamingId(null);
    await data.renameListItem("medicine", m.id, name);
    refetch();
  }

  async function handleDeactivate(m: Medicine) {
    setDeactivatingId(null);
    await data.deactivateListItem("medicine", m.id);
    refetch();
  }

  // Addendum 23, Stage 1.5/D, Amendment G7: accepts correct_units_per_pack/
  // correct_price_per_unit (also their bare units_per_pack/price_per_unit
  // aliases); ignores name/current_* reference columns; a blank correct_*
  // cell means "leave that field unchanged," not an error.
  function validatePackSizeCsv(records: Array<Record<string, string>>): { rows: PackSizeRow[]; preview: CsvPreviewRow[]; fileError?: string } {
    const medicinesByCode = new Map((result?.items ?? []).map((m) => [m.code, m]));
    const rows: PackSizeRow[] = [];
    const preview: CsvPreviewRow[] = [];
    const seenCodes = new Set<string>();

    for (const [i, rec] of records.entries()) {
      const code = (rec.code ?? "").trim();
      const rowNum = i + 2; // 1-indexed + header row
      if (!code) {
        preview.push({ label: `Row ${rowNum}`, outcome: "rejected", reason: "missing code" });
        continue;
      }
      if (seenCodes.has(code)) {
        return { rows: [], preview: [], fileError: `Duplicate code in file: ${code} (row ${rowNum})` };
      }
      seenCodes.add(code);

      const unitsPerPackRaw = rec.correct_units_per_pack ?? rec.units_per_pack ?? "";
      const pricePerUnitRaw = rec.correct_price_per_unit ?? rec.price_per_unit ?? "";

      const med = medicinesByCode.get(code);
      if (!med) {
        preview.push({ label: `${code}`, outcome: "rejected", reason: "unknown code" });
        continue;
      }

      let unitsPerPack: number | undefined;
      if (unitsPerPackRaw.trim() !== "") {
        const n = Number(unitsPerPackRaw);
        if (!Number.isInteger(n) || n < 1) {
          preview.push({ label: `${code} (${med.name})`, outcome: "rejected", reason: "units_per_pack must be an integer >= 1" });
          continue;
        }
        unitsPerPack = n;
      }

      let pricePerUnit: number | undefined;
      if (pricePerUnitRaw.trim() !== "") {
        const n = Number(pricePerUnitRaw);
        if (!Number.isFinite(n) || n < 0 || Math.round(n * 100) !== n * 100) {
          preview.push({ label: `${code} (${med.name})`, outcome: "rejected", reason: "price_per_unit must be >= 0 with at most 2 decimals" });
          continue;
        }
        pricePerUnit = n;
      }

      if (unitsPerPack === undefined && pricePerUnit === undefined) {
        preview.push({ label: `${code} (${med.name})`, outcome: "unchanged", reason: "no correct_* values given" });
        continue;
      }

      const changeParts: string[] = [];
      if (unitsPerPack !== undefined && unitsPerPack !== med.unitsPerPack) changeParts.push(`units ${med.unitsPerPack} -> ${unitsPerPack}`);
      if (pricePerUnit !== undefined && pricePerUnit !== med.pricePerUnit) changeParts.push(`price ${med.pricePerUnit} -> ${pricePerUnit}`);
      if (changeParts.length === 0) {
        preview.push({ label: `${code} (${med.name})`, outcome: "unchanged", reason: "same as current" });
        continue;
      }

      rows.push({ code, unitsPerPack, pricePerUnit });
      preview.push({ label: `${code} (${med.name}): ${changeParts.join(", ")}`, outcome: "will-update" });
    }

    return { rows, preview };
  }

  return (
    <div>
      {!bannerDismissed && hasUnsetPackSize && (
        <div className="mb-3 flex items-center justify-between rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <span>Some active medicines have no pack size set (1 pack = 1 unit). Use &quot;Update pack sizes (CSV)&quot; below to set them.</span>
          <button
            onClick={() => {
              setBannerDismissed(true);
              window.localStorage.setItem(BANNER_DISMISSED_KEY, "true");
            }}
            className="ml-3 text-amber-700 underline"
          >
            Dismiss
          </button>
        </div>
      )}
      <div className="mb-3 flex gap-2">
        <PortalButton onClick={() => setShowCreate((v) => !v)}>{showCreate ? "Cancel" : "Add medicine"}</PortalButton>
        <PortalButton variant="secondary" onClick={() => setShowCsvTool((v) => !v)}>
          {showCsvTool ? "Hide CSV tool" : "Update pack sizes (CSV)"}
        </PortalButton>
      </div>
      {showCsvTool && (
        <div className="mb-4">
          <CsvImportTool<PackSizeRow>
            title="Update pack sizes (CSV)"
            columnHelp={
              <>
                Accepts columns <code>code, correct_units_per_pack, correct_price_per_unit</code> (plain <code>units_per_pack</code>/<code>price_per_unit</code> also
                accepted as aliases). Columns <code>name, current_units_per_pack, current_price_per_unit</code> are reference-only and ignored. A blank correct_* cell
                means &quot;leave unchanged.&quot; Unknown codes are rejected — this tool never creates medicines.
              </>
            }
            validate={validatePackSizeCsv}
            apply={(rows) => data.updateMedicinePackSizes(rows)}
            onApplied={() => refetch()}
          />
        </div>
      )}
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
            {m.isActive && renamingId === m.id && (
              <InlineRenamePrompt initialValue={m.name} onSubmit={(name) => handleRename(m, name)} onCancel={() => setRenamingId(null)} />
            )}
            {m.isActive && deactivatingId === m.id && (
              <InlineConfirm message={`Deactivate "${m.name}"?`} onConfirm={() => handleDeactivate(m)} onCancel={() => setDeactivatingId(null)} />
            )}
            {m.isActive && renamingId !== m.id && deactivatingId !== m.id && (
              <span className="flex gap-2">
                <button onClick={() => setRenamingId(m.id)} className="text-blue underline">
                  Rename
                </button>
                <button onClick={() => setDeactivatingId(m.id)} className="text-red-600 underline">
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
