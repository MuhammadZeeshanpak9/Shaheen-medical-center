/**
 * Weekly backup: exports every table to JSON under backups/<timestamp>/.
 * Supabase's own daily backups (Pro plan) are the primary recovery path;
 * this is a clinic-local supplement, since Vercel has no cron to run it —
 * schedule it on the clinic's own PC via Windows Task Scheduler (see README).
 *
 * Usage: SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/backup.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";

const TABLES = [
  "profiles",
  "patients",
  "symptoms",
  "diagnoses",
  "tests",
  "clinical_signs",
  "medicines",
  "visits",
  "visit_symptoms",
  "visit_diagnoses",
  "visit_tests",
  "visit_medicines",
  "visit_charges",
  "stock_movements",
  "bills",
  "bill_items",
  "app_settings",
  "audit_log",
];

async function main() {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("backup: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.");
    process.exit(1);
  }
  // Node 20 has no native WebSocket global; supabase-js's realtime client needs
  // one even for a script that never subscribes, so provide `ws` explicitly.
  const supabase = createClient(url, serviceKey, { realtime: { transport: ws as never } });

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = join(process.cwd(), "backups", timestamp);
  mkdirSync(outDir, { recursive: true });

  let failed = false;

  for (const table of TABLES) {
    const rows: Record<string, unknown>[] = [];
    const pageSize = 1000;
    let from = 0;
    while (true) {
      const { data, error } = await supabase.from(table).select("*").range(from, from + pageSize - 1);
      if (error) {
        console.error(`FAIL: ${table}: ${error.message}`);
        failed = true;
        break;
      }
      rows.push(...(data ?? []));
      if (!data || data.length < pageSize) break;
      from += pageSize;
    }
    writeFileSync(join(outDir, `${table}.json`), JSON.stringify(rows, null, 2));
    console.log(`OK: ${table} (${rows.length} rows)`);
  }

  if (failed) {
    console.error("backup: one or more tables failed to export.");
    process.exit(1);
  }
  console.log(`backup: complete -> backups/${timestamp}/`);
}

main();
