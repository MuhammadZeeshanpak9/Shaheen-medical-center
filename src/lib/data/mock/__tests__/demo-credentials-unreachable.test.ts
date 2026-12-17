import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { DEMO_CREDENTIALS } from "@/lib/data/mock/demo-fixtures";

// Addendum 18, item 2: turns the one-time manual grep done during planning
// into a standing regression guard. Confirmed by direct inspection: no demo
// password string appears anywhere under supabase/ today — this test makes
// sure that stays true. Walks the filesystem directly (no fast-glob/glob
// dependency exists in this repo) rather than adding a new package for one
// test.
const REPO_ROOT = join(__dirname, "..", "..", "..", "..", "..");

function walk(dir: string, extensions: string[]): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walk(full, extensions));
    } else if (extensions.some((ext) => entry.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe("demo credentials are unreachable outside the mock adapter (Addendum 18, item 2)", () => {
  it("no demo password string appears anywhere under supabase/", () => {
    const passwords = Object.values(DEMO_CREDENTIALS).map((c) => c.password);
    const files = walk(join(REPO_ROOT, "supabase"), [".sql", ".ts"]);
    expect(files.length).toBeGreaterThan(0); // sanity: the walk actually found files

    const hits: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const password of passwords) {
        if (content.includes(password)) {
          hits.push(relative(REPO_ROOT, file)); // never log the matched password value itself
          break;
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("src/lib/data/index.ts binds `data` to exactly one of mockAdapter/supabaseAdapter by name, with no third path", () => {
    // A structural check, not a runtime-env-flip check: NEXT_PUBLIC_DATA_MODE
    // is inlined by Next.js at build time, so it can't be toggled at test
    // time to prove the resolved binding — but the ternary's shape itself is
    // provably a closed two-way choice between the two named imports.
    const indexSource = readFileSync(join(REPO_ROOT, "src", "lib", "data", "index.ts"), "utf8");
    expect(indexSource).toMatch(/DATA_MODE === "supabase" \? supabaseAdapter : mockAdapter/);
    expect(indexSource).toContain('import { mockAdapter } from "@/lib/data/mock/adapter"');
    expect(indexSource).toContain('import { supabaseAdapter } from "./supabase/adapter"');
  });

  it("DEMO_CREDENTIALS is referenced only inside demo-fixtures.ts itself — nothing else imports it directly", () => {
    // Confirmed by direct inspection: DEMO_CREDENTIALS is consumed entirely
    // within demo-fixtures.ts (buildDemoUsers reads it internally); no other
    // file anywhere in src/ imports the named export directly. If that ever
    // changes, the new importer must stay inside src/lib/data/mock/.
    const files = walk(join(REPO_ROOT, "src"), [".ts", ".tsx"]);
    const importers: string[] = [];
    for (const file of files) {
      const rel = relative(REPO_ROOT, file).replace(/\\/g, "/");
      if (rel === "src/lib/data/mock/demo-fixtures.ts" || rel.includes("__tests__/")) continue;
      const content = readFileSync(file, "utf8");
      if (content.includes("DEMO_CREDENTIALS")) importers.push(rel);
    }
    expect(importers).toEqual([]);
    expect(importers.every((f) => f.startsWith("src/lib/data/mock/"))).toBe(true);
  });

  it("next.config.ts aliases both demo-credential-bearing modules away in a supabase-mode build", () => {
    // A runtime `DATA_MODE === "mock"` check around a static import or inline
    // JSX text still ships the unreached branch's content into the bundle —
    // confirmed by a real build + bundle grep during this addendum's work.
    // The only fix that actually worked: resolveAlias substituting a stub
    // module at the bundler level for a NEXT_PUBLIC_DATA_MODE=supabase build.
    // See scripts/check-bundle-for-demo-credentials.ts for the standing,
    // real-build regression guard this structural check can't fully replace.
    const configSource = readFileSync(join(REPO_ROOT, "next.config.ts"), "utf8");
    expect(configSource).toContain('"@/lib/data/mock/adapter": "./src/lib/data/mock/adapter.excluded.ts"');
    expect(configSource).toContain(
      '"@/lib/data/mock/demo-credentials-hint": "./src/lib/data/mock/demo-credentials-hint.excluded.tsx"',
    );

    const excludedAdapter = readFileSync(join(REPO_ROOT, "src", "lib", "data", "mock", "adapter.excluded.ts"), "utf8");
    const excludedHint = readFileSync(
      join(REPO_ROOT, "src", "lib", "data", "mock", "demo-credentials-hint.excluded.tsx"),
      "utf8",
    );
    for (const password of Object.values(DEMO_CREDENTIALS).map((c) => c.password)) {
      expect(excludedAdapter).not.toContain(password);
      expect(excludedHint).not.toContain(password);
    }
  });
});
