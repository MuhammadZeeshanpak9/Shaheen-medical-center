"use client";

import { useRef, useState } from "react";
import PortalButton from "@/components/portal/PortalButton";
import { parseCsv, csvRowsToRecords } from "@/lib/csv";
import { friendlyErrorMessage } from "@/lib/friendly-error";
import type { Result } from "@/lib/data/contract";

/**
 * Addendum 23, Stage 1.5/D: shared CSV preview/apply tool, built once for
 * the medicine pack-size batch update and reused unchanged by Amendment F's
 * tests importer. The caller owns all domain logic — this component only
 * drives the parse -> preview -> confirm -> apply -> summary flow and never
 * invents or guesses data itself.
 */

export interface CsvPreviewRow {
  /** One line of the preview table, e.g. "MED001  Panadol  10 -> 12 packs". */
  label: string;
  outcome: "will-update" | "unchanged" | "rejected";
  reason?: string;
}

export interface CsvImportToolProps<TRow> {
  title: string;
  /** Shown above the file picker — must state the exact accepted/ignored/aliased columns and the "blank = leave unchanged" rule where applicable. */
  columnHelp: React.ReactNode;
  templateHref?: string;
  /** Parses raw CSV records (header-keyed, already trimmed) into validated domain rows + a preview. Returns a rejection reason string instead of throwing for a bad row. */
  validate: (records: Array<Record<string, string>>) => { rows: TRow[]; preview: CsvPreviewRow[]; fileError?: string };
  /** Calls the admin-only apply RPC with the validated rows. */
  apply: (rows: TRow[]) => Promise<Result<unknown>>;
  onApplied?: () => void;
}

export default function CsvImportTool<TRow>({ title, columnHelp, templateHref, validate, apply, onApplied }: CsvImportToolProps<TRow>) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [validatedRows, setValidatedRows] = useState<TRow[] | null>(null);
  const [preview, setPreview] = useState<CsvPreviewRow[] | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);

  function reset() {
    setFileName(null);
    setValidatedRows(null);
    setPreview(null);
    setFileError(null);
    setApplyError(null);
    setSummary(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setSummary(null);
    setApplyError(null);
    if (!file) {
      setFileName(null);
      setValidatedRows(null);
      setPreview(null);
      return;
    }
    setFileName(file.name);
    const text = await file.text();
    const parsed = parseCsv(text);
    const records = csvRowsToRecords(parsed);
    if (records.length === 0) {
      setFileError("No data rows found in this file.");
      setValidatedRows(null);
      setPreview(null);
      return;
    }
    const result = validate(records);
    if (result.fileError) {
      setFileError(result.fileError);
      setValidatedRows(null);
      setPreview(null);
      return;
    }
    setFileError(null);
    setValidatedRows(result.rows);
    setPreview(result.preview);
  }

  async function handleApply() {
    if (!validatedRows || validatedRows.length === 0) return;
    setApplying(true);
    setApplyError(null);
    try {
      const res = await apply(validatedRows);
      if (!res.ok) {
        setApplyError(friendlyErrorMessage(res));
        return;
      }
      const willUpdate = preview?.filter((p) => p.outcome === "will-update").length ?? 0;
      const rejected = preview?.filter((p) => p.outcome === "rejected").length ?? 0;
      setSummary(`Applied: ${willUpdate} updated, ${rejected} rejected.`);
      setValidatedRows(null);
      setPreview(null);
      setFileName(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      onApplied?.();
    } finally {
      setApplying(false);
    }
  }

  const willUpdateCount = preview?.filter((p) => p.outcome === "will-update").length ?? 0;
  const unchangedCount = preview?.filter((p) => p.outcome === "unchanged").length ?? 0;
  const rejectedCount = preview?.filter((p) => p.outcome === "rejected").length ?? 0;

  return (
    <div className="rounded-md border border-line bg-white p-4">
      <h3 className="mb-2 font-semibold text-navy">{title}</h3>
      <div className="mb-3 text-sm text-navy/70">{columnHelp}</div>
      {templateHref && (
        <a href={templateHref} download className="mb-3 inline-block text-sm text-blue underline">
          Download CSV template
        </a>
      )}

      <div className="mb-3 flex items-center gap-2">
        <input ref={fileInputRef} type="file" accept=".csv,text/csv" onChange={handleFileChange} className="text-sm" />
        {(fileName || preview) && (
          <button onClick={reset} className="text-xs text-navy/50 underline">
            Clear
          </button>
        )}
      </div>

      {fileError && <p className="mb-3 text-sm text-red-600">{fileError}</p>}

      {preview && (
        <div className="mb-3">
          <p className="mb-2 text-sm text-navy/70">
            {willUpdateCount} to update, {unchangedCount} unchanged, {rejectedCount} rejected.
          </p>
          <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-md border border-line text-sm">
            {preview.map((row, i) => (
              <li
                key={i}
                className={`px-3 py-1.5 ${row.outcome === "rejected" ? "bg-red-50 text-red-700" : row.outcome === "unchanged" ? "text-navy/40" : "text-navy"}`}
              >
                {row.label}
                {row.reason && <span className="ml-1 text-xs">({row.reason})</span>}
              </li>
            ))}
          </ul>
          {applyError && <p className="mt-2 text-sm text-red-600">{applyError}</p>}
          <div className="mt-3">
            <PortalButton onClick={handleApply} disabled={applying || willUpdateCount === 0}>
              {applying ? "Applying…" : `Apply (${willUpdateCount} rows)`}
            </PortalButton>
          </div>
        </div>
      )}

      {summary && <p className="text-sm text-teal">{summary}</p>}
    </div>
  );
}
