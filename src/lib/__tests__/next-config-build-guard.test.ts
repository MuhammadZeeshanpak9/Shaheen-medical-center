import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Addendum 18b, item 3: structural tests for the production-build fail-safe
 * in next.config.ts (first written by a prior addendum, previously
 * untested) — a production build must refuse to proceed unless
 * NEXT_PUBLIC_DATA_MODE is explicitly "supabase", or the explicit
 * ALLOW_DEMO_BUILD=true escape hatch is set. next dev / vitest must be
 * unaffected (neither sets NODE_ENV=production).
 *
 * next.config.ts's guard is a top-level `if` that throws at module
 * evaluation time, so each case below imports a fresh copy of the module via
 * vi.resetModules() + a dynamic import, with process.env set beforehand.
 */

const ORIGINAL_ENV = { ...process.env };

function setEnv(vars: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.resetModules();
});

async function importFreshConfig() {
  vi.resetModules();
  return import("../../../next.config");
}

describe("next.config.ts production-build fail-safe", () => {
  it("NODE_ENV=production, NEXT_PUBLIC_DATA_MODE unset, ALLOW_DEMO_BUILD unset -> throws", async () => {
    setEnv({ NODE_ENV: "production", NEXT_PUBLIC_DATA_MODE: undefined, ALLOW_DEMO_BUILD: undefined });
    await expect(importFreshConfig()).rejects.toThrow(/NEXT_PUBLIC_DATA_MODE=supabase/);
  });

  it("NODE_ENV=production, NEXT_PUBLIC_DATA_MODE=supabase -> does not throw", async () => {
    setEnv({ NODE_ENV: "production", NEXT_PUBLIC_DATA_MODE: "supabase", ALLOW_DEMO_BUILD: undefined });
    await expect(importFreshConfig()).resolves.toBeTruthy();
  });

  it("NODE_ENV=production, NEXT_PUBLIC_DATA_MODE=mock, ALLOW_DEMO_BUILD=true -> does not throw (deliberate escape hatch)", async () => {
    setEnv({ NODE_ENV: "production", NEXT_PUBLIC_DATA_MODE: "mock", ALLOW_DEMO_BUILD: "true" });
    await expect(importFreshConfig()).resolves.toBeTruthy();
  });

  it("NODE_ENV not production (e.g. test), NEXT_PUBLIC_DATA_MODE unset -> does not throw (next dev/vitest unaffected)", async () => {
    setEnv({ NODE_ENV: "test", NEXT_PUBLIC_DATA_MODE: undefined, ALLOW_DEMO_BUILD: undefined });
    await expect(importFreshConfig()).resolves.toBeTruthy();
  });

  it('NODE_ENV=production, NEXT_PUBLIC_DATA_MODE="Supabase" (wrong case) -> throws', async () => {
    setEnv({ NODE_ENV: "production", NEXT_PUBLIC_DATA_MODE: "Supabase", ALLOW_DEMO_BUILD: undefined });
    await expect(importFreshConfig()).rejects.toThrow(/NEXT_PUBLIC_DATA_MODE=supabase/);
  });

  it('NODE_ENV=production, NEXT_PUBLIC_DATA_MODE="" (empty string) -> throws', async () => {
    setEnv({ NODE_ENV: "production", NEXT_PUBLIC_DATA_MODE: "", ALLOW_DEMO_BUILD: undefined });
    await expect(importFreshConfig()).rejects.toThrow(/NEXT_PUBLIC_DATA_MODE=supabase/);
  });

  it("the error message tells the reader exactly what to set, and frames ALLOW_DEMO_BUILD as a local-only escape hatch never to use on a real deployment", async () => {
    setEnv({ NODE_ENV: "production", NEXT_PUBLIC_DATA_MODE: undefined, ALLOW_DEMO_BUILD: undefined });
    try {
      await importFreshConfig();
      throw new Error("expected importFreshConfig() to throw");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain("NEXT_PUBLIC_DATA_MODE=supabase");
      expect(message).toMatch(/ALLOW_DEMO_BUILD.*never be set/i);
    }
  });

  it("scripts/check-bundle-for-demo-credentials.ts already passes NEXT_PUBLIC_DATA_MODE: \"supabase\" explicitly, so it is unaffected by this guard", () => {
    const scriptPath = path.resolve(__dirname, "../../../scripts/check-bundle-for-demo-credentials.ts");
    const content = readFileSync(scriptPath, "utf8");
    expect(content).toMatch(/NEXT_PUBLIC_DATA_MODE:\s*["']supabase["']/);
  });
});

describe("ALLOW_DEMO_BUILD stays scoped to next.config.ts, its test, and docs (Addendum 18b, item 3/amendment 3)", () => {
  const REPO_ROOT = path.resolve(__dirname, "../../..");
  const ALLOWED_FILES = new Set([path.resolve(REPO_ROOT, "next.config.ts"), path.resolve(REPO_ROOT, "src/lib/__tests__/next-config-build-guard.test.ts")]);
  const EXCLUDED_DIRS = new Set(["node_modules", ".next", ".git", "docs"]);

  function walk(dir: string): string[] {
    const results: string[] = [];
    for (const entry of readdirSync(dir)) {
      if (EXCLUDED_DIRS.has(entry)) continue;
      const full = path.join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        results.push(...walk(full));
      } else {
        results.push(full);
      }
    }
    return results;
  }

  it("no file outside next.config.ts/its test/docs mentions ALLOW_DEMO_BUILD", () => {
    const files = walk(REPO_ROOT);
    const hits: string[] = [];
    for (const file of files) {
      if (ALLOWED_FILES.has(path.resolve(file))) continue;
      let content: string;
      try {
        content = readFileSync(file, "utf8");
      } catch {
        continue; // binary/non-utf8 asset
      }
      if (content.includes("ALLOW_DEMO_BUILD")) {
        hits.push(path.relative(REPO_ROOT, file));
      }
    }
    expect(hits).toEqual([]);
  });

  it("package.json does not reference ALLOW_DEMO_BUILD in any script", () => {
    const pkg = readFileSync(path.resolve(REPO_ROOT, "package.json"), "utf8");
    expect(pkg).not.toContain("ALLOW_DEMO_BUILD");
  });
});
