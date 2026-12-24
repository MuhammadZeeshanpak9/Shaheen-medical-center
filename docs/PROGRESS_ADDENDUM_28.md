# Addendum 28 — progress log

Resume point for this addendum if the session resets. Append one entry per
finished stage; never remove prior entries. No secrets or personal data.

## Single stage — pharmacy may remove a prescribed test or add an unprescribed one — DONE

**Files changed:**
- `supabase/migrations/0038_pharmacy_dispense_added_tests.sql` (new) — `dispense_visit` replaced, same 6-arg signature as 0037. A test line whose `testId` is not in this visit's `visit_tests` is now accepted when the line carries `"added": true` and the test exists and is active; otherwise still rejected. `bill_items.source` is `'prescribed'` or `'pharmacy_added'` per test (reusing the existing `bill_item_source` enum value — no new value added). `visit_dispensed` audit gains `testsAdded`/`testsRemoved`. `visit_tests` is never written to by `dispense_visit`. `finish_visit`/`pharmacy_visit_tests`/everything else from 0037 is untouched (not re-created by this migration).
- `scripts/verify-step7/run-checks.mjs` — new Addendum 28 SQL-check block: non-prescribed-without-`added` rejected, non-prescribed-added-but-inactive rejected, duplicate rejected regardless of origin, 10x rule enforced on an added test, and the exact fixture requested during plan review (medicines 95, prescribed tests Alpha 344 + Test 333 with Test omitted, one added test 500 → pharmacy subtotal 939) proving `testsRemoved`/`testsAdded`/`bill_items.source` and that `visit_tests` is unchanged after dispense.
- `src/lib/data/contract.ts` — `dispenseVisit`'s `testLines` element type gains `added?: boolean`; doc comment updated.
- `src/lib/data/supabase/adapter.ts` — `dispenseVisit` passes `added` through to the RPC's `p_test_lines` payload when present.
- `src/lib/data/mock/adapter.ts` — `dispenseVisit`'s test-line loop mirrors 0038 exactly: prescribed-or-added-and-active check, `source` tracked per billed test, `bill_items` rows get the real source, `testsAdded`/`testsRemoved` computed and added to the `visit_dispensed` audit payload.
- `src/components/portal/pharmacy/DispenseForm.tsx` — prescribed test rows get an "Include" checkbox (default checked; unchecked greys the row, shows "Removed", excluded from the subtotal and the submitted payload). New "+ Add a test not prescribed by the doctor…" search box (`getTests()`, filtered to active and not-already-listed, mirrors the medicines search exactly) adds a removable "Added at pharmacy" row with a prefilled price. A muted "N prescribed test(s) removed from this bill" line appears when relevant. A 0-bill confirmation ("No items are being billed. Close this visit with a 0 bill?") is offered only for a tests-only visit (no prescribed inventory medicine at all) with nothing billable — a visit with prescribed medicines left entirely unchecked instead falls straight through to the existing backend "at least one medicine must be dispensed" validation message, unchanged.
- `src/app/portal/print/receipt-reception/[visitId]/page.tsx` — one-line code comment added above the `prescribedTestNames` block, noting it is fixed before pharmacy runs and never reflects pharmacy-side removals/additions. No code change needed — already correct by construction.
- `docs/ROLE_ACCESS_MATRIX.md` — new "Addendum 28" section documenting the `dispense_visit` validation change; no RLS widened.
- No code change needed in the pharmacy thermal receipt (`src/app/portal/print/receipt/[visitId]/page.tsx`) or the admin sales/visits reports — both are already `kind`/`bill_type`-scoped generically from Addendum 27, confirmed by the new SQL fixture (an added test's `kind='test'` row renders/aggregates identically to a prescribed one) and the pre-existing walk-in-isolation test, which stays green.
- New proof tests: `src/lib/data/__tests__/contract.test.ts` (6 mock-adapter parity tests: reject-without-added, reject-inactive-added, reject-duplicate, accept-valid-added with `source='pharmacy_added'`, 10x rule on an added test, omit-a-prescribed-test → `testsRemoved` populated and the test not billed); `src/components/portal/pharmacy/__tests__/DispenseForm.test.tsx` (5 UI tests: uncheck-a-prescribed-test removes it from the subtotal/payload, search-and-add shows "Added at pharmacy" with prefilled price and a working remove button and never re-offers an already-listed test, an added-but-unpriced test is excluded and shows "Not billed", a tests-only visit with everything removed shows the 0-bill confirm and only submits after explicit confirm, a visit WITH prescribed medicines left entirely unchecked does NOT show the 0-bill confirm and surfaces the existing backend validation message instead).

**Apply order (must be followed in this order when deploying):** `0038` must be applied to the live Supabase project **before** this frontend/adapter code is deployed. New code sending an `"added": true` test line, or omitting a prescribed test, against the OLD (0037) function will hit 0037's stricter "not prescribed for this visit" rejection and will never see the new `testsAdded`/`testsRemoved` audit fields. Old (0037-era) code calling the NEW (0038) function keeps working unchanged — 0038 only loosens one validation rule and adds two audit fields; it never changes the function signature or removes any behavior old callers rely on.

**Verification — all five commands:**
| Command | Result |
|---|---|
| `npx vitest run` | 362 passed, 0 failed (41 files) |
| `npx tsc --noEmit` | clean |
| `npm run build` (supabase mode) | succeeded |
| `npx tsx scripts/check-bundle-for-demo-credentials.ts` | PASS |
| `npx tsx scripts/verify-step7/run-checks.mjs` | 418 passed, 0 failed |

**Defaults implemented:**
- An added test defaults to its own list price when one exists; an unpriced added test (no list price, no override) is skipped from billing (no error), shown as "Not billed" in the UI, and recorded in the existing `testsNotBilled` audit array — same idiom as an unpriced prescribed test.
- Any test price (prescribed or added) is still capped at 10x the test's list price when one exists.
- A removed prescribed test is recorded in `testsRemoved`, never deleted from `visit_tests` — the doctor's prescription record is permanent regardless of what pharmacy ends up billing.
- Business consequence: pharmacy has the same flexibility for tests it already had for medicines — a test the doctor ordered but that turns out unnecessary can be dropped from the bill, and a test the doctor forgot to order (or the patient asks for at the counter) can be added and billed on the same receipt, without ever touching the doctor's own prescribed-test list.

**Not applicable / out of scope, stated plainly:** no `scripts/e2e` directory exists in this repo (confirmed again this addendum) — there is no walkthrough script to extend. `docs/ROLE_ACCESS_MATRIX.md`'s new section serves as the documentation of record for QA scenarios (remove, add, add-then-remove, all-removed) instead.

Nothing was applied to any live Supabase project. Migration 0038 was only ever run against the local PGlite harness in `scripts/verify-step7`. No `git push` — committed locally only, as a separate commit from Addendum 27's.
