import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Structural (non-visual) check — this harness has no browser, so these
 * assertions read the raw source text rather than a rendered DOM. Weaker
 * than a real rendered check, but enough to catch "the conditional wiring
 * was deleted" regressions (Addendum 15, item 6).
 */
function readSrc(relPath: string): string {
  return readFileSync(path.join(process.cwd(), relPath), "utf-8");
}

describe("A4Letterhead structural wiring", () => {
  const component = readSrc("src/components/portal/print/A4Letterhead.tsx");

  it("the shared component renders the full letterhead chrome only when showLetterhead is true", () => {
    expect(component).toContain("showLetterhead");
    expect(component).toContain("letterheadConfig.clinicName");
    expect(component).toContain("letterheadConfig.tagline");
    expect(component).toContain("letterheadConfig.footer.notValidForCourt");
    expect(component).toContain("letterheadConfig.footer.address");
  });

  it("omits the letterhead chrome entirely when showLetterhead is false", () => {
    // The false branch must return early with just `children` — no header/footer markup duplicated in that branch.
    const falseBranch = component.slice(component.indexOf("if (!showLetterhead)"), component.indexOf("return (\n    <div className=\"mx-auto max-w-[210mm]"));
    expect(falseBranch).not.toContain("letterheadConfig.clinicName");
    expect(falseBranch).not.toContain("letterheadConfig.footer");
  });

  const pages = [
    { name: "prescription", file: "src/app/portal/print/prescription/[visitId]/page.tsx" },
    { name: "receipt-reception", file: "src/app/portal/print/receipt-reception/[visitId]/page.tsx" },
    { name: "walkin-bill A4 branch", file: "src/app/portal/print/walkin-bill/[billId]/page.tsx" },
  ];

  for (const { name, file } of pages) {
    it(`${name} page wires printLetterheadOnA4 into A4Letterhead's showLetterhead prop`, () => {
      const src = readSrc(file);
      expect(src).toContain("A4Letterhead");
      expect(src).toContain("printLetterheadOnA4");
      expect(src).toMatch(/showLetterhead=\{.*printLetterheadOnA4.*\}|showLetterhead\}/);
    });
  }

  it("the walk-in bill thermal (80mm) branch has no letterhead wiring — thermal is explicitly unaffected", () => {
    const src = readSrc("src/app/portal/print/walkin-bill/[billId]/page.tsx");
    const thermalBranch = src.slice(src.indexOf('format === "thermal"'), src.indexOf("const showLetterhead = settings"));
    expect(thermalBranch).not.toContain("A4Letterhead");
    expect(thermalBranch).not.toContain("printLetterheadOnA4");
  });

  it("the prescription page formats the patient-line date via the Karachi helper, not a raw unzoned toLocaleString()", () => {
    const src = readSrc("src/app/portal/print/prescription/[visitId]/page.tsx");
    expect(src).toContain("formatKarachiDate");
    expect(src).not.toMatch(/visit\.createdAt\)\.toLocaleDateString\(\)/);
  });

  // Addendum 17, Part D — the client confirmed app_settings.clinic_address is
  // correct; the letterhead footer must read it LIVE, falling back to
  // letterheadConfig's own address only when app_settings has none set.
  it("prefers the footerAddress prop over the config fallback, falling back only when the prop is empty", () => {
    expect(component).toContain("footerAddress");
    expect(component).toMatch(/footerAddress\s*\|\|\s*letterheadConfig\.footer\.address/);
  });

  it("the old wrong letterhead address text is gone everywhere", () => {
    const config = readSrc("src/lib/print/letterhead-config.ts");
    expect(config).not.toContain("Jamia Masjid Inayat Ullah");
    expect(config).not.toContain("VIP Phase");
    expect(config).toContain("Inayatullah Masjid");
  });

  for (const { name, file } of pages) {
    it(`${name} page passes the live app_settings clinicAddress as footerAddress`, () => {
      const src = readSrc(file);
      expect(src).toMatch(/footerAddress=\{settings\?\.clinicAddress\}/);
    });
  }
});
