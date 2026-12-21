import { describe, expect, it } from "vitest";
import { parseCsv, csvRowsToRecords } from "@/lib/csv";

describe("parseCsv (Addendum 23, Stage 1.5/D)", () => {
  it("parses a simple CSV with header and rows", () => {
    const parsed = parseCsv("code,name\nMED001,Panadol\nMED002,Brufen\n");
    expect(parsed.header).toEqual(["code", "name"]);
    expect(parsed.rows).toEqual([
      ["MED001", "Panadol"],
      ["MED002", "Brufen"],
    ]);
  });

  it("strips a leading UTF-8 BOM", () => {
    const parsed = parseCsv("﻿code,name\nMED001,Panadol\n");
    expect(parsed.header).toEqual(["code", "name"]);
  });

  it("handles quoted fields with embedded commas", () => {
    const parsed = parseCsv('code,name\nMED001,"Panadol, Extra"\n');
    expect(parsed.rows).toEqual([["MED001", "Panadol, Extra"]]);
  });

  it("handles quoted fields with embedded newlines", () => {
    const parsed = parseCsv('code,name\nMED001,"Panadol\nExtra"\n');
    expect(parsed.rows).toEqual([["MED001", "Panadol\nExtra"]]);
  });

  it("handles escaped double-quotes inside a quoted field", () => {
    const parsed = parseCsv('code,name\nMED001,"Panadol ""Extra"""\n');
    expect(parsed.rows).toEqual([['MED001', 'Panadol "Extra"']]);
  });

  it("handles CRLF line endings", () => {
    const parsed = parseCsv("code,name\r\nMED001,Panadol\r\n");
    expect(parsed.rows).toEqual([["MED001", "Panadol"]]);
  });

  it("handles a file with no trailing newline", () => {
    const parsed = parseCsv("code,name\nMED001,Panadol");
    expect(parsed.rows).toEqual([["MED001", "Panadol"]]);
  });

  it("drops trailing fully-blank rows", () => {
    const parsed = parseCsv("code,name\nMED001,Panadol\n\n\n");
    expect(parsed.rows).toEqual([["MED001", "Panadol"]]);
  });

  it("returns empty header/rows for an empty string", () => {
    const parsed = parseCsv("");
    expect(parsed.header).toEqual([]);
    expect(parsed.rows).toEqual([]);
  });
});

describe("csvRowsToRecords", () => {
  it("maps rows to objects keyed by trimmed header", () => {
    const parsed = parseCsv("code, name \nMED001,Panadol\n");
    const records = csvRowsToRecords(parsed);
    expect(records).toEqual([{ code: "MED001", name: "Panadol" }]);
  });

  it("pads missing trailing columns with empty strings", () => {
    const parsed = parseCsv("code,name,price\nMED001,Panadol\n");
    const records = csvRowsToRecords(parsed);
    expect(records).toEqual([{ code: "MED001", name: "Panadol", price: "" }]);
  });
});
