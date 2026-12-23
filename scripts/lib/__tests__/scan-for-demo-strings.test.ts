import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanForDemoStrings } from "../scan-for-demo-strings";

/**
 * Addendum 26, Step 4: proves scanForDemoStrings (the function
 * scripts/check-bundle-for-demo-credentials.ts delegates to) actually fails
 * when a demo password or demo/dev UI string is present, using a disposable
 * fake ".next"-shaped directory — not a real `next build`, which would make
 * this test far too slow to run as part of the normal suite.
 */
describe("scanForDemoStrings", () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  function makeFakeBuildOutput(content: string): string {
    dir = mkdtempSync(join(tmpdir(), "demo-scan-test-"));
    const staticDir = join(dir, ".next", "static");
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, "chunk.js"), content, "utf8");
    return dir;
  }

  it("reports no hits for clean output", () => {
    const root = makeFakeBuildOutput("export function Foo() { return null; }");
    const hits = scanForDemoStrings(root, [join(".next", "static")]);
    expect(hits).toEqual([]);
  });

  it("fails (reports a hit) when a demo password leaks into the output", () => {
    const root = makeFakeBuildOutput('const defaultPassword = "admin123";');
    const hits = scanForDemoStrings(root, [join(".next", "static")]);
    expect(hits).toHaveLength(1);
    expect(hits[0].needle).toBe("admin123");
    expect(hits[0].file).toContain("chunk.js");
  });

  it("fails (reports a hit) when demo/dev UI text leaks into the output", () => {
    const root = makeFakeBuildOutput('return React.createElement("div", null, "DEMO MODE text and Demo credentials here");');
    const hits = scanForDemoStrings(root, [join(".next", "static")]);
    const needles = hits.map((h) => h.needle);
    expect(needles).toContain("Demo credentials");
  });

  it("fails (reports a hit) for DevTestPanel/DemoModeBanner/lorem ipsum leaking in", () => {
    const root = makeFakeBuildOutput("DemoModeBanner DevTestPanel lorem ipsum dolor sit amet");
    const hits = scanForDemoStrings(root, [join(".next", "static")]);
    const needles = hits.map((h) => h.needle);
    expect(needles).toEqual(expect.arrayContaining(["DemoModeBanner", "DevTestPanel", "lorem ipsum"]));
  });

  it("does not throw and returns no hits when the given directory does not exist", () => {
    dir = mkdtempSync(join(tmpdir(), "demo-scan-test-"));
    const hits = scanForDemoStrings(dir, [join(".next", "static")]);
    expect(hits).toEqual([]);
  });

  it("ignores .js.map files (server-only source maps, never served to a browser)", () => {
    dir = mkdtempSync(join(tmpdir(), "demo-scan-test-"));
    const serverDir = join(dir, ".next", "server");
    mkdirSync(serverDir, { recursive: true });
    writeFileSync(join(serverDir, "page.js.map"), '{"sourcesContent":["// DemoModeBanner lives here, admin123 too"]}', "utf8");
    const hits = scanForDemoStrings(dir, [join(".next", "server")]);
    expect(hits).toEqual([]);
  });
});
