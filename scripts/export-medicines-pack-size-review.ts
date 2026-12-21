/**
 * Addendum 23, Stage 1.5/D: writes data/medicines_pack_size_review.csv — a
 * review export of every active medicine's current units_per_pack/
 * price_per_unit, with blank correct_* columns for the clinic to fill in.
 * The output is re-uploadable as-is via Admin > Lists > Medicines >
 * "Update pack sizes (CSV)", which accepts this exact column set (see
 * Amendment G7: correct_* columns, or their units_per_pack/price_per_unit
 * aliases; current_* and name are reference-only and ignored; a blank
 * correct_* cell means "leave unchanged").
 *
 * Usage: SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/export-medicines-pack-size-review.ts
 */
import { writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";

function csvField(value: string | number): string {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function main() {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("export-medicines-pack-size-review: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.");
    process.exit(1);
  }
  const supabase = createClient(url, serviceKey, { realtime: { transport: ws as never } });

  const { data: medicines, error } = await supabase
    .from("medicines")
    .select("code, name, units_per_pack, price_per_unit")
    .eq("is_active", true)
    .order("code");
  if (error) {
    console.error(`export-medicines-pack-size-review: ${error.message}`);
    process.exit(1);
  }

  const header = "code,name,current_units_per_pack,current_price_per_unit,correct_units_per_pack,correct_price_per_unit";
  const lines = (medicines ?? []).map((m) => [csvField(m.code), csvField(m.name), csvField(m.units_per_pack), csvField(m.price_per_unit), "", ""].join(","));
  const outPath = "data/medicines_pack_size_review.csv";
  writeFileSync(outPath, [header, ...lines].join("\n") + "\n", "utf-8");
  console.log(`export-medicines-pack-size-review: wrote ${lines.length} rows to ${outPath}.`);
}

main();
