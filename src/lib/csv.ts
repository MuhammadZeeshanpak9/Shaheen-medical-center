// Addendum 23, Stage 1.5/D (shared with Amendment F's tests importer): a
// minimal, dependency-free CSV parser. BOM-tolerant, handles quoted fields
// (including embedded commas/newlines/escaped double-quotes), CRLF or LF.
// Not a full RFC 4180 implementation, but covers everything a spreadsheet
// export produces.

export interface ParsedCsv {
  header: string[];
  rows: string[][];
}

export function parseCsv(raw: string): ParsedCsv {
  let text = raw;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  const n = text.length;

  function pushField() {
    row.push(field);
    field = "";
  }
  function pushRow() {
    pushField();
    rows.push(row);
    row = [];
  }

  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ",") {
      pushField();
      i += 1;
      continue;
    }
    if (ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "\n") {
      pushRow();
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  // Last field/row (if the file didn't end with a newline).
  if (field.length > 0 || row.length > 0) pushRow();

  // Drop fully-blank trailing rows (common with trailing newlines).
  while (rows.length > 0 && rows[rows.length - 1].every((c) => c.trim() === "")) rows.pop();

  if (rows.length === 0) return { header: [], rows: [] };
  const [header, ...body] = rows;
  return { header: header.map((h) => h.trim()), rows: body };
}

/** Maps a parsed CSV's rows to objects keyed by header name (trimmed, as-is — caller handles aliasing/case). */
export function csvRowsToRecords(parsed: ParsedCsv): Array<Record<string, string>> {
  return parsed.rows.map((row) => {
    const rec: Record<string, string> = {};
    parsed.header.forEach((key, idx) => {
      rec[key] = (row[idx] ?? "").trim();
    });
    return rec;
  });
}
