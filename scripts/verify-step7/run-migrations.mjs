import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, "..", "..", "supabase", "migrations");

export async function freshDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  const stub = readFileSync(join(__dirname, "bootstrap-auth-stub.sql"), "utf8");
  await db.exec(stub);

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    try {
      await db.exec(sql);
    } catch (err) {
      throw new Error(`Migration ${file} failed: ${err.message}`);
    }
  }
  return db;
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());
if (isMain) {
  freshDb()
    .then(() => {
      console.log("All migrations applied successfully.");
      process.exit(0);
    })
    .catch((err) => {
      console.error("FAILED:", err.message);
      process.exit(1);
    });
}
