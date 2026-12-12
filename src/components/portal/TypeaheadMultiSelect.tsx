"use client";

import { useMemo, useState } from "react";
import type { ListItem } from "@/lib/data/contract";

export interface SelectedItem {
  id: string | null; // null for free-text "Other"
  label: string;
}

/** Prefix-then-contains filter: items whose name starts with the query sort before those that merely contain it. */
function filterAndSort(items: ListItem[], query: string): ListItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const starts: ListItem[] = [];
  const contains: ListItem[] = [];
  for (const item of items) {
    const name = item.name.toLowerCase();
    if (name.startsWith(q)) starts.push(item);
    else if (name.includes(q)) contains.push(item);
  }
  return [...starts, ...contains].slice(0, 20);
}

export default function TypeaheadMultiSelect({
  label,
  items,
  selected,
  onChange,
  allowOther = true,
}: {
  label: string;
  items: ListItem[];
  selected: SelectedItem[];
  onChange: (next: SelectedItem[]) => void;
  allowOther?: boolean;
}) {
  const [query, setQuery] = useState("");
  const activeItems = useMemo(() => items.filter((i) => i.isActive), [items]);
  const suggestions = useMemo(() => filterAndSort(activeItems, query), [activeItems, query]);

  function addItem(item: SelectedItem) {
    if (selected.some((s) => s.id === item.id && s.label === item.label)) return;
    onChange([...selected, item]);
    setQuery("");
  }

  function removeItem(index: number) {
    onChange(selected.filter((_, i) => i !== index));
  }

  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-navy">{label}</label>
      <div className="flex flex-wrap gap-1.5">
        {selected.map((s, i) => (
          <span key={`${s.id ?? "other"}-${i}`} className="flex items-center gap-1 rounded-full bg-sky px-2.5 py-1 text-xs text-navy">
            {s.label}
            <button onClick={() => removeItem(i)} className="text-navy/50 hover:text-navy">
              ✕
            </button>
          </span>
        ))}
      </div>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={`Add ${label.toLowerCase()}…`}
        className="mt-1.5 w-full rounded-md border border-line px-3 py-2 text-sm"
      />
      {query && (
        <ul className="mt-1 max-h-48 overflow-y-auto rounded-md border border-line bg-white text-sm shadow-sm">
          {suggestions.map((item) => (
            <li key={item.id}>
              <button onClick={() => addItem({ id: item.id, label: item.name })} className="block w-full px-3 py-1.5 text-left hover:bg-sky/40">
                {item.name}
              </button>
            </li>
          ))}
          {allowOther && (
            <li>
              <button onClick={() => addItem({ id: null, label: query.trim() })} className="block w-full px-3 py-1.5 text-left text-navy/70 hover:bg-sky/40">
                Other: &quot;{query.trim()}&quot;
              </button>
            </li>
          )}
          {suggestions.length === 0 && !allowOther && <li className="px-3 py-1.5 text-navy/50">No matches.</li>}
        </ul>
      )}
    </div>
  );
}
