/**
 * Addendum 18, item 2 (amendment B) + Addendum 26: builds the app in
 * supabase mode with placeholder env values and fails if any literal demo
 * password string ("admin123", "reception123", "doctor123", "pharmacy123")
 * or demo/dev-only UI text ("Demo credentials", "mock mode", "Demo mode",
 * "DemoModeBanner", "DevTestPanel", "lorem ipsum") shows up anywhere in the
 * shipped .next/static or .next/server output. Run this before every real
 * deploy, and whenever src/lib/data/index.ts, next.config.ts's
 * turbopack.resolveAlias, DevTestPanel.tsx, DemoModeBanner.tsx, or
 * login/page.tsx change.
 *
 * The scan itself lives in scripts/lib/scan-for-demo-strings.ts so it can be
 * unit-tested (including a negative test proving it fails on injected
 * content) without re-running a full `next build` per test.
 *
 * Never run this against real Supabase credentials — the env values here
 * are inert placeholders used only so the build doesn't fail on missing
 * NEXT_PUBLIC_SUPABASE_* vars; no network call is made during `next build`.
 *
 * Usage: npx tsx scripts/check-bundle-for-demo-credentials.ts
 */
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { scanForDemoStrings } from "./lib/scan-for-demo-strings";

const REPO_ROOT = join(__dirname, "..");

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

console.log("Scanning .next/static and .next/server for demo password and demo/dev UI strings...");
const hits = scanForDemoStrings(REPO_ROOT, [join(".next", "static"), join(".next", "server")]);

if (hits.length > 0) {
  console.error("FAIL: demo/dev strings found in the production bundle:");
  for (const hit of hits) {
    console.error(`  ${hit.file} contains "${hit.needle}"`);
  }
  process.exit(1);
}

console.log("PASS: no demo password or demo/dev UI strings found in the production bundle.");
