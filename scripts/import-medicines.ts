/**
 * One-time medicines import from a clinic-provided CSV. No real medicine
 * list exists yet (the mock's demo medicines are hand-authored fixtures,
 * not client data) — this script is generic and documents the columns it
 * expects, to be pointed at whatever CSV the clinic ultimately provides.
 *
 * Expected CSV columns (header row, any order): code,name,company,units_per_pack,
 * price_per_unit,opening_stock_base_units
 *   - company is optional (blank allowed).
 *   - opening_stock_base_units is optional; omit or set to 0 to import with no stock.
 *
 * Opening stock is applied via the service-role-only import_opening_stock() RPC
 * (supabase/migrations/0009_medicine_column_lockdown.sql), never a direct
 * stock_on_hand UPDATE, so it is correctly recorded as an 'opening' stock_movements row.
 *
 * Usage: SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/import-medicines.ts <path-to-csv> <admin-username>
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import ws from "ws";

function parseCsv(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => line.split(","));
}

async function main() {
  const [csvPath, adminUsername] = process.argv.slice(2);
  if (!csvPath || !adminUsername) {
    console.error("Usage: npx tsx scripts/import-medicines.ts <path-to-csv> <admin-username>");
    process.exit(1);
  }

  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("import-medicines: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.");
    process.exit(1);
  }
  // Node 20 has no native WebSocket global; supabase-js's realtime client needs
  // one even for a script that never subscribes, so provide `ws` explicitly.
  const supabase = createClient(url, serviceKey, { realtime: { transport: ws as never } });

  const { data: actor, error: actorError } = await supabase.from("profiles").select("id").eq("username", adminUsername.toLowerCase()).maybeSingle();
  if (actorError || !actor) {
    console.error(`import-medicines: no profile found for username "${adminUsername}".`);
    process.exit(1);
  }

  const text = readFileSync(csvPath, "utf-8");
  const rows = parseCsv(text);
  const [header, ...dataRows] = rows;
  const col = (name: string) => header.indexOf(name);
  const idx = {
    code: col("code"),
    name: col("name"),
    company: col("company"),
    unitsPerPack: col("units_per_pack"),
    pricePerUnit: col("price_per_unit"),
    openingStock: col("opening_stock_base_units"),
  };
  if (idx.code === -1 || idx.name === -1 || idx.unitsPerPack === -1 || idx.pricePerUnit === -1) {
    console.error("import-medicines: CSV must have code,name,units_per_pack,price_per_unit columns at minimum.");
    process.exit(1);
  }

  let imported = 0;
  let failed = 0;

  for (const row of dataRows) {
    const code = row[idx.code]?.trim();
    const name = row[idx.name]?.trim();
    const unitsPerPack = Number(row[idx.unitsPerPack]);
    const pricePerUnit = Number(row[idx.pricePerUnit]);
    const openingStock = idx.openingStock === -1 ? 0 : Number(row[idx.openingStock] || 0);
    const company = idx.company === -1 ? null : row[idx.company]?.trim() || null;

    if (!code || !name || !Number.isFinite(unitsPerPack) || unitsPerPack <= 0 || !Number.isFinite(pricePerUnit) || pricePerUnit <= 0) {
      console.error(`SKIP: invalid row for code "${code ?? "?"}"`);
      failed++;
      continue;
    }

    const { data: medicine, error } = await supabase
      .from("medicines")
      .upsert({ code, name, company, units_per_pack: unitsPerPack, price_per_unit: pricePerUnit }, { onConflict: "code" })
      .select("id")
      .single();
    if (error || !medicine) {
      console.error(`FAIL: ${code}: ${error?.message}`);
      failed++;
      continue;
    }

    if (openingStock > 0) {
      const { error: stockError } = await supabase.rpc("import_opening_stock", {
        p_medicine_id: medicine.id,
        p_quantity_base_units: openingStock,
        p_actor_id: actor.id,
      });
      if (stockError) {
        console.error(`FAIL: ${code} opening stock: ${stockError.message}`);
        failed++;
        continue;
      }
    }

    imported++;
    console.log(`OK: ${code} - ${name}`);
  }

  console.log(`import-medicines: ${imported} imported, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main();
