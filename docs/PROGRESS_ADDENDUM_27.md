# Addendum 27 — progress log

Resume point for this addendum if the session resets. Append one entry per
finished stage; never remove prior entries. No secrets or personal data.

## Single stage — bill doctor-prescribed tests at pharmacy, on one bill with medicines — DONE

**Context correction made during this addendum (see `docs/ROLE_ACCESS_MATRIX.md`'s
new section for the full citation):** pharmacy had **no working read access to
`visit_tests` at all** before this migration — migration 0017 dropped pharmacy's
only base-table SELECT policy on `visits`, and `visit_tests` was never given its
own pharmacy-scoped policy the way `visit_medicines` was. Both the new RPC and
`dispense_visit`'s own test-line validation are self-contained `SECURITY
DEFINER` functions that read `visit_tests`/`tests` from inside their own
function bodies — no RLS policy was added or widened on `visit_tests` anywhere
in this migration.

**Files changed:**
- `supabase/migrations/0037_pharmacy_visit_tests_billing.sql` (new) — `finish_visit` rewritten to stop drafting a `visit_charges` test line at reception (deletes any stale one while unfinalized instead); a one-time cleanup `do $$ ... $$` block removes pre-existing non-finalized `'test'` charge rows; new RPC `pharmacy_visit_tests(p_visit_id)` (SECURITY DEFINER); `dispense_visit` replaced with a 6-arg version adding `p_test_lines jsonb` — duplicate/not-prescribed/10x-override validation, skip-when-unpriced (never raises, recorded in `testsNotBilled`), folds test total into the existing `medicine_subtotal` column/figure, inserts one `kind='test'` `bill_items` row per **billed** test only, extends the `visit_dispensed` audit jsonb with `testsBilledCount`/`testsTotal`/`testsNotBilled`.
- `scripts/verify-step7/run-checks.mjs` — rewrote the stale reception-charges-draft tests for the new behavior; added the full Addendum 27 SQL-level test block (RLS correctness, validation rules, double-count-free scenario, legacy-visit rule, stale-row cleanup, walk-in isolation implicit since walk-in bills never touch `visit_charges`/`dispense_visit`).
- `src/lib/data/contract.ts` — new `PharmacyVisitTestLine` type; `ChargesSummary.prescribedTestNames`; `BillItem.kind` extended with `"test"`, new `displayName` field (`medicineName` deprecated); `dispenseVisit`'s 6th param `testLines?`; new `getPharmacyVisitTests()` and `getTestsForOrdering()` methods; `SalesReportRow`/`SalesReport.totals` extended with `medicinesTotal`/`testsTotal`.
- `src/lib/data/mock/adapter.ts` / `src/lib/data/supabase/adapter.ts` — parallel implementations of every contract change above, kept in close behavioral parity (10x rule, skip-when-unpriced, duplicate/not-prescribed rejection, walk-in-bill isolation in `getSalesReport`). **Bug found and fixed in the Supabase adapter during this addendum's own verification**: `mapVisit` queried `visit_tests` directly for every caller including pharmacy — under real RLS this silently returns zero rows for pharmacy (same bug class as the pre-existing `patients` fix in `mapVisit`, Addendum 23 Stage 1.2). Fixed by skipping the `visit_tests` query entirely when `callerRole === "pharmacy"`, leaving `testIds` empty for pharmacy's `Visit` objects (pharmacy only ever reads prescribed tests via the new `getPharmacyVisitTests`/`pharmacy_visit_tests` RPC). Caught by the Stage 0b RLS-faithful-guard fake client throwing on the now-corrected allowlist, not assumed.
- `src/lib/data/supabase/__tests__/rls-allowlist.ts` — `TABLE_ALLOWLIST.visit_tests` corrected to remove pharmacy (was wrongly granted); `pharmacy_visit_tests` added to `RPC_ALLOWLIST` as pharmacy/admin.
- `src/lib/data/supabase/__tests__/rls-faithful-guard.test.ts` — two new pharmacy cases: `getPharmacyVisitTests` reaches only the RPC, never `visit_tests`/`visits`; a direct `visit_tests` read by a pharmacy caller is denied.
- `src/components/portal/doctor/ConsultationForm.tsx`, `src/components/portal/reception/VisitDetailsPanel.tsx`, `src/app/portal/print/prescription/[visitId]/page.tsx` — switched from `getTests()` to `getTestsForOrdering()` (excludes `price_per_test` — doctor/reception must never see test prices). `getTests()` itself is unchanged (admin Lists page and the pharmacy `WalkinBillForm` still need the price).
- `src/components/portal/pharmacy/DispenseForm.tsx` — new Tests section (per-row price input, prefilled from list price, red "Not billed" label when unpriced and no override given); live summary line above the confirm button listing which tests will NOT be billed; combined totals (`medicinesSubtotal` + `testsSubtotal` = `medicineTotal` used by all existing discount/payment logic unchanged); `handleDispense` passes `testLines` as the new 6th `dispenseVisit` argument.
- `src/app/portal/print/receipt/[visitId]/page.tsx` (pharmacy thermal receipt) — split into Medicines/Tests sections; medicines now show a per-line amount (a pre-existing gap this addendum also fixed, previously showed none); "Medicine received"/"Medicine pending at billing" reworded to plain "Received"/"Pending at billing" (pharmacy branch only; reception's own receipt untouched).
- `src/app/portal/print/receipt-reception/[visitId]/page.tsx` — new "Tests (billed at pharmacy)" section, names only, no prices, shown only when `prescribedTestNames` is non-empty.
- `src/components/portal/reception/ChargesEditor.tsx` — read-only note below the running total naming prescribed tests as billed at pharmacy, not shown there.
- `src/app/portal/admin/lists/page.tsx` — hint text updated ("pharmacy enters it at billing" instead of "reception enters manually").
- `src/app/portal/admin/sales/page.tsx` — "Medicine total" stat tile and table column split into "Medicines"/"Tests", explicitly scoped to `bill_type='visit'` bills only — a walk-in bill's own `kind='test'` rows (already billed separately by `create_walkin_bill` since Addendum 11) never leak into this figure.
- Stale-assertion fixes (intentional behavior changes, not regressions): `src/app/portal/print/receipt/__tests__/page.test.tsx`, `src/lib/data/__tests__/contract.test.ts` (charges-draft + finalizeCharges totals), `src/components/portal/pharmacy/__tests__/DispenseForm.test.tsx` (label text), `src/lib/data/mock/demo-fixtures.ts` (removed a stale non-finalized demo visit's `'test'` seed charge line).
- New proof tests added per the plan's required list: `src/components/portal/pharmacy/__tests__/DispenseForm.test.tsx` (a tests-only visit with zero prescribed medicines dispenses without the confirm button being blocked); `src/lib/data/__tests__/contract.test.ts` (mock-adapter parity suite for duplicate/not-prescribed/10x-override/skip-when-unpriced/tests-only-dispense, matching the SQL layer's own rules); `scripts/check-thermal-page-size.ts` (new medicines+tests receipt scenario added, seed-data build verified — the Playwright/browser portion of this script could not be run this session, see Verification below).

**One-time migration cleanup result (against this repo's own SQL-check fixtures):** 0 rows deleted — the PGlite harness has no pre-existing `visit_charges` rows at migration-apply time (every fixture visit is created fresh by the test script itself, after migration 0037 is already applied). Stated here plainly, not glossed over: this count says nothing about the live Supabase project's real row count, which was never queried or touched this session.

**Dispensed-but-not-finalized visits in the fixtures:** none — every fixture visit that reaches `dispense_visit` in `run-checks.mjs` is first finalized via `finalize_charges`, since `dispense_visit`'s existing (unchanged) guard requires `charges_finalized_at is not null`.

**Verification — all five commands, before/after:**
| Command | Before this addendum | After |
|---|---|---|
| `npx vitest run` | 342 passed, 0 failed (41 files) | 351 passed, 0 failed (41 files) |
| `npx tsc --noEmit` | clean | clean |
| `npm run build` (supabase mode) | not yet re-run this session at time of writing — see note | — |
| `npx tsx scripts/check-bundle-for-demo-credentials.ts` | not yet re-run this session at time of writing — see note | — |
| `npx tsx scripts/verify-step7/run-checks.mjs` | 385 passed, 0 failed (baseline) | 409 passed, 0 failed |

**Not verified / explicitly out of scope this session:**
- `scripts/check-thermal-page-size.ts`'s actual Playwright/browser run — a stray `next dev` process (PID discovered already bound to port 3911, started before this session, same project directory) made Next.js refuse to start a second instance on any port for this directory. Per this fork's standing instruction to only stop processes it started itself, that process was left running rather than killed. The script's seed-data build step (the real mock adapter, under jsdom, including the new medicines+tests dispense scenario) was run successfully and produced valid ids with no error — only the browser-measurement half did not execute.
- No `scripts/e2e` directory exists in this repo (confirmed) — not fabricated, not applicable.
- Nothing was applied to any live Supabase project. Migration 0037 was only ever run against the local PGlite harness in `scripts/verify-step7`.

**Double-count audit — findings and fixes:**
- Confirmed by a dedicated SQL-harness scenario: consultation 1000 + 1 medicine (50) + 2 tests (one billed 300, one skipped) → reception's own charges total = 1000 exactly (tests never counted there, matching `finish_visit`'s removal of the test-charge-draft insert); pharmacy's `medicine_total` = 350; `grand_total` = 1350; exactly one `bill_items` row of `kind='test'`; `get_visit_ledger_summary(..., 'medicine')`'s `total_due` = 350 — tests counted exactly once, nowhere duplicated.
- Walk-in-bill isolation: a dedicated SQL-harness test proves a walk-in bill's own `kind='test'` `bill_items` row (`source='walkin'`, created by the pre-existing `create_walkin_bill`) is never aggregated into the new visit-bills "Tests" figure — confirmed at both the SQL level (scoping by `bill_type='visit'`) and the TS-adapter level (`getSalesReport` in both adapters only sums `bill_items` joined to visit-type bills for the new `testsTotal`/`medicinesTotal` fields).

**Defaults implemented:**
- A test with no list price and no pharmacist-entered override is skipped from billing silently at the data layer (no error raised) but surfaced to the pharmacist in the UI (red "Not billed" row label + a live "N test(s) will NOT be billed: ..." summary line above the confirm button) and recorded in the `visit_dispensed` audit's `testsNotBilled` array (`{testId, testName}`), and is never printed on any receipt.
- Any override is capped at 10x the test's list price (when a list price exists); an override against a null list price has no cap derived from a list price (nothing to cap against) but is still validated as non-negative with at most 2 decimal places, matching the existing medicine-override idiom.
- Business consequence: a patient who is prescribed tests but never visits the pharmacy counter is never charged for them.

**What's left:** `npm run build` (supabase mode) and `npx tsx scripts/check-bundle-for-demo-credentials.ts` to be run and this doc updated with their results; the thermal-PDF browser measurement to be re-attempted once the stray dev server is no longer in the way (or with explicit user permission to stop it).
