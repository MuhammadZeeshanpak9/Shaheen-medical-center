# Addendum 30 — progress log

Resume point for this addendum if the session resets. Append one entry per
finished stage; never remove prior entries. No secrets or personal data.

## Single stage — login-loop, patient-search, and silent pending-balance fixes — DONE

**Files changed:**
- `src/app/portal/layout.tsx` — now branches on `NEXT_PUBLIC_DATA_MODE`. In supabase mode, checks a real session via `createServerSupabaseClient()` + `auth.getUser()` and redirects to `/login?reason=session` when there is none — this is the actual fix for the login loop. In mock mode, keeps the original `MOCK_SESSION_COOKIE_NAME` cookie check byte-for-byte.
- `src/app/portal/PortalShell.tsx` — the existing "no user" redirect (covers a valid session with a missing/inactive profile) now goes to `/login?reason=session` instead of a bare `/login`, so this case also surfaces a visible message instead of landing with no explanation.
- `src/app/login/page.tsx` — reads `window.location.search` inside a mount `useEffect` (deliberately not `useSearchParams()`, to avoid any `<Suspense>`/prerender requirement) and shows a neutral message, true in both cases that reach it, when `reason=session` is present: "Your session has ended or your account is not active. Please sign in again, or contact the administrator."
- `src/lib/data/supabase/adapter.ts` — new `escapePostgrestOrValue()` helper (quotes/escapes a value for safe use inside a PostgREST `.or()` filter). `searchPatients`'s reception/admin branch now always matches `full_name`, and only adds a `phone` clause when the typed query normalizes via `normalizePkPhone` or has 3+ digits — never for a purely alphabetic query, which would otherwise build an empty/near-empty `phone.ilike.%%` pattern matching every row. Pharmacy's branch (name-only, no phone) is unchanged.
- `src/lib/data/mock/helpers.ts` — `matchesPatientSearch` gets the identical fix: always tries `full_name`, only tries `phone` when the digit-stripped query has 3+ digits.
- `src/components/portal/PatientSearchBox.tsx` — placeholder updated to "Search by name, patient code or phone number…".
- `src/components/portal/PendingBalanceBadge.tsx` — tracks `hasLoadedOnce`/`failed` separately from `balance`. A fetch failure before any success ever happened renders a muted "Balance unavailable" (with a tooltip) instead of nothing. Once a balance has loaded successfully at least once, a later failed poll keeps showing the last-known balance — it is never replaced by the error state.
- `docs/ROLE_ACCESS_MATRIX.md` — new "Addendum 30" section; no RLS/RPC grant changed, no migration added.
- New tests: `src/app/portal/__tests__/layout.test.tsx` (4 tests — supabase-mode signed-in renders, supabase-mode signed-out redirects with `?reason=session` (the explicit login-loop smoke test), mock-mode cookie-present renders, mock-mode cookie-absent redirects); `src/app/portal/__tests__/PortalShell.test.tsx` extended (1 new test — no-user redirects to `/login?reason=session`); `src/app/login/__tests__/page.test.tsx` (new, 2 tests — `?reason=session` shows the neutral message, no param shows nothing); `src/components/portal/__tests__/PendingBalanceBadge.test.tsx` (new, 4 tests — positive balance shown, zero shows nothing, a never-successful fetch shows "Balance unavailable", a fetch that succeeds then later fails keeps the last-known balance); `src/lib/data/__tests__/contract.test.ts` extended (8 new tests for `searchPatients`'s name/phone-gate behavior, covering a name-only query matching only its real matches (not every patient), case-insensitivity, all four phone formats, a mixed name+3-digits query, a 2-digit query never triggering the phone branch, patient-code search unaffected, no-match, and pharmacy's result shape staying name-only).

**Audit of every other place that might depend on the mock cookie/mock-mode assumption while running in supabase mode (requested explicitly, not assumed):**
| Item | Status | Reason |
|---|---|---|
| `proxy.ts` behavior for `/login` and `/portal/*` | OK, no change | Already branches on `NEXT_PUBLIC_DATA_MODE`; its `matcher` is `["/portal/:path*"]` only — it never touches `/login` and is a pure session-refresh pass-through with no redirect logic of its own. |
| Valid session, missing/inactive profile → silent loop risk | Fixed | `getCurrentUser` already returned `ok(null)` for this case (no loop — `PortalShell` already redirected once), but with no visible message. `PortalShell.tsx`'s redirect now carries `?reason=session`, and `login/page.tsx` shows the neutral message for it. Covered by a new test in `PortalShell.test.tsx`. |
| `signOut` clearing the real session without depending on the mock cookie | OK, no change | `supabase/adapter.ts`'s `signOut` already calls `supabase.auth.signOut()`; `TopBar.tsx`'s `handleSignOut` then does `router.push("/login")` directly — this path never touches `layout.tsx`'s guard and has no mock dependency. |
| `src/app/api/admin/_auth.ts`, admin API routes, `SessionGuard`, `TopBar`, role-home usage | OK, no change | `requireAdminCaller` already uses `createServerSupabaseClient()` + a `profiles` lookup, no mock dependency. Grepped every file under `src/app/api/admin/` and `SessionGuard.tsx` for "mock" — zero hits. |
| Login page error path (wrong password, unknown username) | OK, no change | `signIn` already returns friendly, visible `VALIDATION_ERROR`/`UNAUTHENTICATED`/`FORBIDDEN` messages, already rendered via `setError` in `login/page.tsx` (never a raw page refresh); username is already `.trim().toLowerCase()`'d before building the `@staff.shaheen.local` address. |

**Why supabase-mode login seemed to work in earlier local testing:** most likely because earlier sessions' own verification (Addendum 24/26/27) only ever ran `npm run build` and the bundle-credential scanner in supabase mode — never an actual interactive sign-in against `/portal/*` with a real session — so `layout.tsx`'s mock-only guard was never exercised end-to-end. Anything beyond this inference is unknown.

**Local production-build sign-in check:** attempted `NEXT_PUBLIC_DATA_MODE=supabase npm run build` — succeeded, `/login` still prerenders as static, confirming the `useEffect`-based `?reason=session` read avoided any `<Suspense>`/prerender issue. Sign-in itself against the live project was **not attempted**: this session has no password to any existing staff account on the live (and only) Supabase project, and creating, resetting, or guessing one is explicitly out of scope — the only live project is production, and no data may be created, edited, or deleted there. Reliance is on the new vitest tests instead (`layout.test.tsx`'s supabase-mode smoke test, which fails if a signed-in supabase user is ever redirected to `/login` by the portal layout), per the addendum's own stated fallback.

**Verification — all five commands:**
| Command | Result |
|---|---|
| `npx vitest run` | 382 passed, 0 failed (44 files) |
| `npx tsc --noEmit` | clean |
| `npm run build` (supabase mode) | succeeded |
| `npx tsx scripts/check-bundle-for-demo-credentials.ts` | PASS |
| `npx tsx scripts/verify-step7/run-checks.mjs` | 418 passed, 0 failed (unchanged — no migration touched) |

**Where reception sees pending balance today (confirmed, not changed beyond the silent-failure fix):** `PatientDetail.tsx` (after a patient is selected from search results) and `TodayVisitsList.tsx` (per-visit row in the day's visit list). It is **not** shown directly inside `PatientSearchBox`'s own result rows — a receptionist only sees it after clicking into a result, not in the results list itself. Proposed, not implemented, per "change only what is listed": add a `PendingBalanceBadge` to each `PatientSearchBox` result row as a follow-up, so a receptionist sees pending balance at the moment they're choosing a patient, not only after opening the detail view.

**Deploy steps (after approval):**
1. `git push` this commit to `origin/main`.
2. Trigger a Vercel redeploy (no migration to apply first — this addendum added none).
3. Sign in once per role (reception, pharmacy, doctor, admin) and confirm no redirect loop back to `/login`.
4. In reception, search for a patient by partial name (not just code/phone) and confirm it finds them.
5. Open a patient with a known pending balance and confirm the badge shows it; if the network briefly fails, confirm the badge keeps showing the last-known value rather than disappearing or erroring.

Nothing was applied to any live Supabase project; no data was created, edited, or deleted there. No migration added (0001-0038 stay frozen). Committed locally only — no `git push` performed as part of this addendum, per the explicit "no push" instruction.

## Addendum 31 — hard navigation after sign-in (amended into the same commit)

`src/app/login/page.tsx`'s `handleSubmit` now does `window.location.assign(roleHome[...] ?? "/portal")` instead of `router.push(...)` after a successful sign-in — a full page load guarantees the freshly set Supabase cookies are sent on the very next request to the server-side portal layout guard, with no stale client router cache. The now-unused `useRouter` import and `router` variable were removed. Mock mode is unaffected — it goes through the same `handleSubmit` path and still lands on the correct role home, just via a hard navigation instead of a client-side one. Added one test (`src/app/login/__tests__/page.test.tsx`) asserting `window.location.assign` is called with the signed-in user's role home. Verification re-run clean: 383/383 vitest, tsc clean, supabase-mode build succeeded, bundle scan PASS.
