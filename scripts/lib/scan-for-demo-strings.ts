import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const DEMO_PASSWORDS = ["admin123", "reception123", "doctor123", "pharmacy123"];
// Addendum 26: demo/dev-only UI text that must never ship in a supabase-mode
// build, in addition to the literal passwords above. Case-sensitive on
// purpose — "demo" alone would false-positive on unrelated words.
export const DEMO_UI_STRINGS = ["Demo credentials", "mock mode", "Demo mode", "DemoModeBanner", "DevTestPanel", "lorem ipsum"];

export function walk(dir: string): string[] {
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

export type DemoStringHit = { file: string; needle: string };

/** Scans every file under `dirs` (relative to `repoRoot`) for any string in DEMO_PASSWORDS/DEMO_UI_STRINGS. */
export function scanForDemoStrings(repoRoot: string, dirs: string[]): DemoStringHit[] {
  const files = dirs.flatMap((dir) => {
    try {
      // .js.map files are server-side build artifacts (never written under
      // .next/static, confirmed: Next.js only emits them for the server
      // bundle unless productionBrowserSourceMaps is set, which this repo
      // does not set) and are never served to a browser or returned in any
      // HTTP response. Their sourcesContent embeds original source text
      // (including comments), so scanning them would false-positive on a
      // component name mentioned in a comment that is never itself rendered
      // — e.g. DemoModeBanner.excluded.tsx's own explanatory comment.
      return walk(join(repoRoot, dir)).filter((f) => !f.endsWith(".map"));
    } catch {
      return []; // directory doesn't exist (e.g. a fresh checkout with no .next yet)
    }
  });
  const hits: DemoStringHit[] = [];
  for (const file of files) {
    let content: string;
    try {
      content = readFileSync(file, "utf8");
    } catch {
      continue; // binary/non-utf8 asset, e.g. fonts or images
    }
    for (const needle of [...DEMO_PASSWORDS, ...DEMO_UI_STRINGS]) {
      if (content.includes(needle)) {
        hits.push({ file: file.slice(repoRoot.length + 1), needle });
      }
    }
  }
  return hits;
}
