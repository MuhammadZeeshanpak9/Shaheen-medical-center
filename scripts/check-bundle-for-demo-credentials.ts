/**
 * Addendum 18, item 2 (amendment B): builds the app in supabase mode with
 * placeholder env values and fails if any literal demo password string
 * ("admin123", "reception123", "doctor123", "pharmacy123") shows up
 * anywhere in the shipped .next/static or .next/server output. Run this
 * before every real deploy, and whenever src/lib/data/index.ts,
 * next.config.ts's turbopack.resolveAlias, DevTestPanel.tsx, or
 * login/page.tsx change.
 *
 * Never run this against real Supabase credentials — the env values here
 * are inert placeholders used only so the build doesn't fail on missing
 * NEXT_PUBLIC_SUPABASE_* vars; no network call is made during `next build`.
 *
 * Usage: npx tsx scripts/check-bundle-for-demo-credentials.ts
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(__dirname, "..");
const DEMO_PASSWORDS = ["admin123", "reception123", "doctor123", "pharmacy123"];

function walk(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walk(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

console.log("Building in supabase mode with placeholder env values...");
rmSync(join(REPO_ROOT, ".next", "static"), { recursive: true, force: true });
rmSync(join(REPO_ROOT, ".next", "server"), { recursive: true, force: true });
execFileSync("npm", ["run", "build"], {
  cwd: REPO_ROOT,
  stdio: "inherit",
  shell: true,
  env: {
    ...process.env,
    NEXT_PUBLIC_DATA_MODE: "supabase",
    NEXT_PUBLIC_SUPABASE_URL: "https://placeholder.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "placeholder",
  },
});

console.log("Scanning .next/static and .next/server for demo password strings...");
const files = [...walk(join(REPO_ROOT, ".next", "static")), ...walk(join(REPO_ROOT, ".next", "server"))];
const hits: { file: string; password: string }[] = [];
for (const file of files) {
  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch {
    continue; // binary/non-utf8 asset, e.g. fonts or images
  }
  for (const password of DEMO_PASSWORDS) {
    if (content.includes(password)) {
      hits.push({ file: file.slice(REPO_ROOT.length + 1), password });
    }
  }
}

if (hits.length > 0) {
  console.error("FAIL: demo password strings found in the production bundle:");
  for (const hit of hits) {
    console.error(`  ${hit.file} contains "${hit.password}"`);
  }
  process.exit(1);
}

console.log("PASS: no demo password strings found in the production bundle.");
