"use client";

import { useState } from "react";
import { data } from "@/lib/data";
import type { Patient, PharmacyPatientView } from "@/lib/data/contract";

export default function PatientSearchBox({
  onSelect,
  placeholder = "Search by name, patient code or phone number…",
}: {
  onSelect: (patient: Patient | PharmacyPatientView) => void;
  placeholder?: string;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Array<Patient | PharmacyPatientView>>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    const res = await data.searchPatients(query.trim());
    setSearching(false);
    setSearched(true);
    if (res.ok) setResults(res.data.items);
  }

  return (
    <div>
      <form onSubmit={handleSearch} className="flex gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          className="flex-1 rounded-md border border-line px-3 py-2 text-sm"
        />
        <button type="submit" className="rounded-md bg-blue px-4 py-2 text-sm font-semibold text-white hover:bg-navy">
          Search
        </button>
      </form>

      {searching && <p className="mt-2 text-sm text-navy/60">Searching…</p>}

      {!searching && searched && results.length === 0 && <p className="mt-2 text-sm text-navy/60">No matching patients.</p>}

      {!searching && results.length > 0 && (
        <ul className="mt-3 divide-y divide-line rounded-md border border-line bg-white">
          {results.map((p) => (
            <li key={p.id}>
              <button
                onClick={() => onSelect(p)}
                className="flex w-full items-center justify-between px-4 py-2 text-left text-sm hover:bg-sky/40"
              >
                <span>
                  <span className="font-medium text-navy">{p.fullName}</span>{" "}
                  <span className="text-navy/50">({p.patientCode})</span>
                </span>
                {"phoneDisplay" in p && <span className="text-navy/60">{p.phoneDisplay}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
