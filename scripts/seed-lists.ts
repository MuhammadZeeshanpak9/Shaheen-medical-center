/**
 * Real-DB version of generate-mock-lists.ts: seeds symptoms, diagnoses, and
 * clinical_signs from the same 3 CSVs in data/, upserting on `code` so this
 * script is safe to re-run. Fails loudly on a row-count mismatch, exactly
 * like the mock generator.
 *
 * Usage: SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/seed-lists.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";

const DATA_DIR = join(process.cwd(), "data");

interface Spec {
  csv: string;
  idCol: string;
  nameCol: string;
  expectedCount: number;
  table: string;
}

const specs: Spec[] = [
  { csv: "HMS_Symptoms_Master.csv", idCol: "symptom_id", nameCol: "symptom_name", expectedCount: 422, table: "symptoms" },
  { csv: "HMS_Diagnoses_Master.csv", idCol: "diagnosis_id", nameCol: "diagnosis_name", expectedCount: 667, table: "diagnoses" },
  { csv: "HMS_Clinical_Signs_Master.csv", idCol: "sign_id", nameCol: "sign_name", expectedCount: 475, table: "clinical_signs" },
];

function parseCsv(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => line.split(","));
}

async function main() {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("seed-lists: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.");
    process.exit(1);
  }
  // Node 20 has no native WebSocket global; supabase-js's realtime client needs
  // one even for a script that never subscribes, so provide `ws` explicitly.
  const supabase = createClient(url, serviceKey, { realtime: { transport: ws as never } });

  let failed = false;

  for (const spec of specs) {
    const path = join(DATA_DIR, spec.csv);
    const text = readFileSync(path, "utf-8");
    const rows = parseCsv(text);
    const [header, ...dataRows] = rows;
    const idIdx = header.indexOf(spec.idCol);
    const nameIdx = header.indexOf(spec.nameCol);

    if (idIdx === -1 || nameIdx === -1) {
      console.error(`FAIL: ${spec.csv} missing expected columns ${spec.idCol}/${spec.nameCol}`);
      failed = true;
      continue;
    }
    if (dataRows.length !== spec.expectedCount) {
      console.error(`FAIL: ${spec.csv} has ${dataRows.length} rows, expected ${spec.expectedCount}`);
      failed = true;
      continue;
    }

    const items = dataRows.map((row) => ({ code: row[idIdx], name: row[nameIdx], is_active: true }));
    const { error } = await supabase.from(spec.table).upsert(items, { onConflict: "code" });
    if (error) {
      console.error(`FAIL: ${spec.table} upsert error: ${error.message}`);
      failed = true;
      continue;
    }
    console.log(`OK: ${spec.csv} -> ${spec.table} (${items.length} rows)`);
  }

  if (failed) {
    console.error("seed-lists: one or more tables failed validation.");
    process.exit(1);
  }
}

main();
