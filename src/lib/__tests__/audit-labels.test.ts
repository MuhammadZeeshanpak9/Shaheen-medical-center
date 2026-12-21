import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { AUDIT_ACTION_LABELS, auditActionLabel } from "../audit-labels";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const MIGRATIONS_DIR = path.resolve(REPO_ROOT, "supabase/migrations");

/**
 * Addendum 23, Phase 2, Stage 6: every action string literal passed as the
 * second argument to write_audit_log(...) in any migration must have a
 * human label in audit-labels.ts — this scans the real migration files
 * (not a hand-maintained duplicate list) so a future migration that adds a
 * new action string without a label fails this test immediately.
 */
function actionStringsFromMigrations(): Set<string> {
  const actions = new Set<string>();
  for (const file of readdirSync(MIGRATIONS_DIR)) {
    if (!file.endsWith(".sql")) continue;
    const content = readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    const callPattern = /write_audit_log\([^,]+,\s*'([a-z_]+)'/g;
    for (const match of content.matchAll(callPattern)) {
      actions.add(match[1]);
    }
  }
  return actions;
}

describe("audit-labels.ts covers every write_audit_log action string in the migrations", () => {
  it("found at least one action string (sanity check the scan itself works)", () => {
    expect(actionStringsFromMigrations().size).toBeGreaterThan(20);
  });

  it("every action string found in the migrations has a label in AUDIT_ACTION_LABELS", () => {
    const missing = [...actionStringsFromMigrations()].filter((action) => !(action in AUDIT_ACTION_LABELS));
    expect(missing).toEqual([]);
  });

  it("includes the new Stage 5/6 action string from migration 0036", () => {
    expect(AUDIT_ACTION_LABELS.dispense_price_override).toBeDefined();
  });
});

describe("auditActionLabel", () => {
  it("returns the known label for a mapped action", () => {
    expect(auditActionLabel("visit_dispensed")).toBe("Visit dispensed");
  });

  it("falls back to a readable capitalized form for an unknown action", () => {
    expect(auditActionLabel("some_future_action")).toBe("Some future action");
  });

  it("returns the input unchanged for an empty string", () => {
    expect(auditActionLabel("")).toBe("");
  });
});
