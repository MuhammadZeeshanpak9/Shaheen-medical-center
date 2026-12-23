/**
 * Addendum 24, Stage D — proves the thermal receipt/walk-in-bill print
 * pages size their printed PDF page to the actual content, not a full
 * viewport-height page, without a physical printer.
 *
 * Per Amendment 3: the mock adapter's store lives in the browser's own
 * localStorage (confirmed by reading src/lib/data/mock/store.ts) and there
 * is no seeding backdoor anywhere in src/. This script builds the seed data
 * by running the REAL mock adapter (the exact module the UI imports) inside
 * a jsdom environment — the same technique this repo's own test suite
 * already uses (see src/app/portal/print/receipt/__tests__/page.test.tsx)
 * — then serializes the resulting MockState into the SAME localStorage
 * format src/lib/data/mock/store.ts's own `persist()` writes, and injects
 * that into a real Playwright browser via `page.addInitScript` before the
 * app's own code ever runs. This is not a bypass of the adapter's
 * validation: every row was produced by calling signIn/registerPatientAndVisit/
 * dispenseVisit/createWalkinBill etc. for real, under jsdom, exactly as a
 * browser session would. The browser itself still signs in through the
 * real /login form (demo credentials already public in
 * src/lib/data/mock/demo-credentials-hint.tsx) so the session cookie the
 * route guard reads is set by the real app, not forged.
 *
 * Per Amendment 4: uses playwright-core (no bundled browser download),
 * launched against the system's already-installed Chrome, falling back to
 * Edge.
 *
 * Per Amendment 2: verification is non-circular — it never trusts the same
 * scrollHeight the app's own ThermalPage computed. It independently
 * measures the receipt wrapper's getBoundingClientRect().bottom under
 * `page.emulateMedia({ media: 'print' })` and checks the generated PDF's
 * page size against THAT measurement.
 */
import { JSDOM } from "jsdom";
import { chromium, type Browser, type Page } from "playwright-core";
import { mkdirSync, readFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

const PORT = 3911;
const BASE_URL = `http://localhost:${PORT}`;
const OUT_DIR = path.join(process.cwd(), "data", "print-checks");
const THERMAL_CUTTER_GAP_MM = 8;
const MM_PER_PX = 25.4 / 96;
// Must match STORAGE_KEY in src/lib/data/mock/store.ts exactly.
const MOCK_STORAGE_KEY = "smc_mock_store_v6";

interface Measurement {
  file: string;
  widthMm: number;
  heightMm: number;
  pageCount: number;
  expectedHeightMm: number;
}

const results: Measurement[] = [];
const failures: string[] = [];

/** Minimal PDF media-box / page-count reader — avoids a second new
 * dependency just to read back what Playwright itself just wrote. PDF page
 * objects declare /MediaBox [x0 y0 x1 y1] in default-user-space points
 * (1pt = 1/72in); page count is the number of distinct /Type /Page (not
 * /Pages) objects. */
function readPdfPageInfo(pdfPath: string): { widthMm: number; heightMm: number; pageCount: number } {
  const buf = readFileSync(pdfPath, "latin1");
  const pageMatches = buf.match(/\/Type\s*\/Page(?!s)/g) ?? [];
  const mediaBoxMatch = buf.match(/\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/);
  if (!mediaBoxMatch) throw new Error(`No /MediaBox found in ${pdfPath}`);
  const x0 = Number(mediaBoxMatch[1]);
  const y0 = Number(mediaBoxMatch[2]);
  const x1 = Number(mediaBoxMatch[3]);
  const y1 = Number(mediaBoxMatch[4]);
  const ptToMm = 25.4 / 72;
  return { widthMm: (x1 - x0) * ptToMm, heightMm: (y1 - y0) * ptToMm, pageCount: pageMatches.length };
}

async function findBrowserChannel(): Promise<"chrome" | "msedge" | null> {
  for (const channel of ["chrome", "msedge"] as const) {
    const browser = await chromium.launch({ channel }).catch(() => null);
    if (browser) {
      await browser.close();
      return channel;
    }
  }
  return null;
}

/**
 * Builds the seed data by running the REAL mock adapter under jsdom (same
 * technique as this repo's own tests), then returns the final, real
 * MockState serialized exactly as store.ts's persist() would write it.
 * Returns the visit/bill ids created, for building print URLs.
 */
async function buildSeedData(): Promise<{ stateJson: string; ids: Record<string, string> }> {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  (globalThis as any).window = dom.window;
  (globalThis as any).document = dom.window.document;

  const { mockAdapter, resetDemoData } = await import("../src/lib/data/mock/adapter");
  const { getState } = await import("../src/lib/data/mock/store");
  resetDemoData();

  async function signIn(username: string, password: string) {
    const res = await mockAdapter.signIn(username, password);
    if (!res.ok) throw new Error(`signIn(${username}) failed: ${res.message}`);
  }

  async function makeDispensedReceiptVisit(opts: {
    patientName: string;
    phone: string;
    medicineQueries: string[];
    discountPercent?: number;
    amountReceived?: number;
    testIds?: string[];
  }): Promise<string> {
    await signIn("reception", "reception123");
    const reg = await mockAdapter.registerPatientAndVisit({ fullName: opts.patientName, phone: opts.phone, doctorId: "u-doctor1", consultationFee: 500 });
    if (!reg.ok) throw new Error(`registerPatientAndVisit failed: ${reg.message}`);
    const visitId = reg.data.visit.id;

    await signIn("doctor1", "doctor123");
    const started = await mockAdapter.startConsultation(visitId);
    if (!started.ok) throw new Error(`startConsultation failed: ${started.message}`);
    const finished = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: opts.testIds ?? [], medicines: [] });
    if (!finished.ok) throw new Error(`finishVisit failed: ${finished.message}`);

    await signIn("reception", "reception123");
    const finalized = await mockAdapter.finalizeCharges(visitId);
    if (!finalized.ok) throw new Error(`finalizeCharges failed: ${finalized.message}`);

    await signIn("pharmacy", "pharmacy123");
    const addedLines: Array<{ medicineId: string; quantity: number; isPack: boolean }> = [];
    for (const query of opts.medicineQueries) {
      const search = await mockAdapter.searchMedicines(query);
      if (!search.ok || search.data.items.length === 0) throw new Error(`No medicine found for "${query}"`);
      addedLines.push({ medicineId: search.data.items[0].id, quantity: 1, isPack: false });
    }
    const testLines = (opts.testIds ?? []).map((testId) => ({ testId }));
    const dispensed = await mockAdapter.dispenseVisit(visitId, [], addedLines, opts.discountPercent ?? 0, opts.amountReceived, testLines);
    if (!dispensed.ok) throw new Error(`dispenseVisit failed: ${dispensed.message}`);
    return visitId;
  }

  const ids: Record<string, string> = {};

  ids.receiptOneItem = await makeDispensedReceiptVisit({
    patientName: "Thermal Check One Item",
    phone: "0311-9700001",
    medicineQueries: ["Panadol 500"],
  });
  ids.receiptTenItemsLongName = await makeDispensedReceiptVisit({
    patientName: "A Very Long Sixty Character Patient Name For Wrap Test!!",
    phone: "0311-9700002",
    medicineQueries: ["Panadol 500", "Augmentin", "Brufen", "Flagyl", "Panadol CF", "Risek", "Calpol", "Amoxil", "Disprin", "Sinarest"],
  });
  ids.receiptPending = await makeDispensedReceiptVisit({
    patientName: "Thermal Check Pending Balance",
    phone: "0311-9700003",
    medicineQueries: ["Panadol 500"],
    amountReceived: 0,
  });
  ids.receiptDiscount = await makeDispensedReceiptVisit({
    patientName: "Thermal Check Discount",
    phone: "0311-9700004",
    medicineQueries: ["Panadol 500", "Brufen"],
    discountPercent: 10,
  });
  // Addendum 27: a bill with both medicines and prescribed tests billed at
  // pharmacy, to prove the receipt's new Medicines/Tests split still fits
  // one page.
  ids.receiptMedicinesAndTests = await makeDispensedReceiptVisit({
    patientName: "Thermal Check Medicines And Tests",
    phone: "0311-9700005",
    medicineQueries: ["Panadol 500", "Brufen"],
    testIds: ["t-TEST001", "t-TEST002"],
  });

  await signIn("admin", "admin123");
  const longAddress = "Shaheen Medical Center, Plot 120-A, Block C, Main Boulevard, Gulberg III, Near City Towers, Lahore, Punjab, Pakistan 54000";
  const settingsRes = await mockAdapter.updateSettings({ clinicAddress: longAddress });
  if (!settingsRes.ok) throw new Error(`updateSettings failed: ${settingsRes.message}`);

  await signIn("pharmacy", "pharmacy123");
  async function makeWalkinBill(opts: { customerName: string; lineCount: number; discountPercent?: number; pending?: boolean }): Promise<string> {
    const lines = Array.from({ length: opts.lineCount }, (_, i) => ({
      kind: "service" as const,
      serviceId: null,
      lineName: `Service item ${i + 1}`,
      unitPrice: 50 + i,
      quantity: 1,
    }));
    const created = await mockAdapter.createWalkinBill({
      customerName: opts.customerName,
      customerPhone: opts.pending ? "0311-9700099" : undefined,
      discountPercent: opts.discountPercent ?? 0,
      idempotencyKey: `thermal-check-${opts.customerName}-${Math.random()}`,
      lines,
      amountReceived: opts.pending ? 0 : undefined,
    });
    if (!created.ok) throw new Error(`createWalkinBill failed: ${created.message}`);
    return created.data.bill.id;
  }

  ids.walkinOneItem = await makeWalkinBill({ customerName: "Thermal Walkin One", lineCount: 1 });
  ids.walkinTenItemsLongName = await makeWalkinBill({ customerName: "A Sixty Character Walk-in Customer Name For Wrap Test!!", lineCount: 10 });
  ids.walkinThirtyItemsDiscount = await makeWalkinBill({ customerName: "Thermal Walkin Thirty Items", lineCount: 30, discountPercent: 5 });
  ids.walkinPending = await makeWalkinBill({ customerName: "Thermal Walkin Pending", lineCount: 2, pending: true });

  const stateJson = JSON.stringify(getState());
  return { stateJson, ids };
}

async function login(page: Page, username: string, password: string) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle" });
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await page.waitForURL(/\/portal\//, { timeout: 10_000 });
}

async function measureAndAssert(page: Page, url: string, outFile: string, label: string) {
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForTimeout(600); // let the 300ms auto-print timer + style injection settle

  await page.emulateMedia({ media: "print" });
  // Independent measurement — a fresh DOM query, never anything ThermalPage computed/exposed.
  const bottomPx = await page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll("div")) as HTMLElement[];
    const wrapper = candidates.find((el) => el.style.width?.endsWith("mm")) ?? document.body;
    return wrapper.getBoundingClientRect().bottom;
  });
  const expectedContentMm = bottomPx * MM_PER_PX;
  const expectedHeightMm = expectedContentMm + THERMAL_CUTTER_GAP_MM;

  mkdirSync(OUT_DIR, { recursive: true });
  const outPath = path.join(OUT_DIR, outFile);
  await page.pdf({ path: outPath, preferCSSPageSize: true });

  const { widthMm, heightMm, pageCount } = readPdfPageInfo(outPath);
  const text = await page.evaluate(() => document.body.textContent ?? "");

  results.push({ file: outFile, widthMm, heightMm, pageCount, expectedHeightMm });

  const checks: Array<[boolean, string]> = [
    [pageCount === 1, `${label}: expected exactly 1 PDF page, got ${pageCount}`],
    [Math.abs(widthMm - 80) <= 1, `${label}: expected width 80mm +/-1mm, got ${widthMm.toFixed(2)}mm`],
    [Math.abs(heightMm - expectedHeightMm) <= 2, `${label}: expected height within 2mm of ${expectedHeightMm.toFixed(2)}mm, got ${heightMm.toFixed(2)}mm`],
    [heightMm - expectedContentMm >= 6 && heightMm - expectedContentMm <= 10, `${label}: trailing gap expected 6-10mm, got ${(heightMm - expectedContentMm).toFixed(2)}mm`],
    [
      !/Shaheen Medical Center — Staff Portal/.test(text) && !/Demo credentials/.test(text) && !/Simulate/.test(text),
      `${label}: shell chrome text leaked into the printed page`,
    ],
  ];
  for (const [ok, msg] of checks) if (!ok) failures.push(msg);
}

async function main() {
  console.log("Building seed data via the real mock adapter under jsdom...");
  const { stateJson, ids } = await buildSeedData();
  console.log("Seed data built. Visit/bill ids:", ids);

  const channel = await findBrowserChannel();
  if (!channel) {
    console.error("Neither Chrome nor Edge was found on this machine via Playwright's channel launch.");
    console.error("A full `playwright install chromium` would download roughly 130-170MB. Not installing anything automatically.");
    process.exit(1);
  }
  console.log(`Using browser channel: ${channel}`);

  const server: ChildProcess = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    cwd: process.cwd(),
    env: { ...process.env, NEXT_PUBLIC_DATA_MODE: "" },
    shell: true,
  });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Dev server did not start in time")), 60_000);
    server.stdout?.on("data", (d) => {
      const s = d.toString();
      process.stdout.write(s);
      if (/Ready in|started server/i.test(s)) {
        clearTimeout(timeout);
        resolve();
      }
    });
    server.stderr?.on("data", (d) => process.stderr.write(d));
    server.on("exit", (code) => reject(new Error(`Dev server exited early with code ${code}`)));
  });
  await new Promise((r) => setTimeout(r, 1500));

  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ channel });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.addInitScript(
      ({ key, value }) => {
        window.localStorage.setItem(key, value);
        (window as any).print = () => {};
      },
      { key: MOCK_STORAGE_KEY, value: stateJson },
    );

    await login(page, "pharmacy", "pharmacy123");
    await measureAndAssert(page, `${BASE_URL}/portal/print/receipt/${ids.receiptOneItem}`, "receipt-1item.pdf", "Receipt (1 item)");
    await measureAndAssert(page, `${BASE_URL}/portal/print/receipt/${ids.receiptTenItemsLongName}`, "receipt-10items-longname.pdf", "Receipt (10 items, 60-char name)");
    await measureAndAssert(page, `${BASE_URL}/portal/print/receipt/${ids.receiptPending}`, "receipt-pending.pdf", "Receipt (pending balance)");
    await measureAndAssert(page, `${BASE_URL}/portal/print/receipt/${ids.receiptDiscount}`, "receipt-discount.pdf", "Receipt (discount)");
    await measureAndAssert(page, `${BASE_URL}/portal/print/receipt/${ids.receiptMedicinesAndTests}`, "receipt-medicines-and-tests.pdf", "Receipt (medicines + tests)");

    await measureAndAssert(page, `${BASE_URL}/portal/print/walkin-bill/${ids.walkinOneItem}?format=thermal`, "walkin-1item.pdf", "Walk-in (1 item)");
    await measureAndAssert(
      page,
      `${BASE_URL}/portal/print/walkin-bill/${ids.walkinTenItemsLongName}?format=thermal`,
      "walkin-10items-longname-longaddress.pdf",
      "Walk-in (10 items, 60-char name, long address)",
    );
    await measureAndAssert(page, `${BASE_URL}/portal/print/walkin-bill/${ids.walkinThirtyItemsDiscount}?format=thermal`, "walkin-30items-discount.pdf", "Walk-in (30 items, discount)");
    await measureAndAssert(page, `${BASE_URL}/portal/print/walkin-bill/${ids.walkinPending}?format=thermal`, "walkin-pending.pdf", "Walk-in (pending balance)");

    console.log("\n--- Measured mm table ---");
    for (const r of results) {
      console.log(`${r.file}: ${r.widthMm.toFixed(1)}mm x ${r.heightMm.toFixed(1)}mm (expected ~${r.expectedHeightMm.toFixed(1)}mm, ${r.pageCount} page(s))`);
    }

    if (failures.length > 0) {
      console.error("\n--- FAILURES ---");
      failures.forEach((f) => console.error(" - " + f));
      process.exitCode = 1;
    } else {
      console.log("\nAll thermal page-size checks passed.");
    }
  } finally {
    await browser?.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
