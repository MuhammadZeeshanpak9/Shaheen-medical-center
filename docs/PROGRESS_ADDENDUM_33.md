# Addendum 33 — progress log

Resume point for this addendum if the session resets. Append one entry per
finished stage; never remove prior entries. No secrets or personal data.

## Single stage — lock-reason diagnostics + small hardening — DONE

**Files changed:**
- `src/lib/supabase/session-diagnostics.ts` (new) — `recordSessionDiagnostic(reason, trigger, error)`: builds a non-secret diagnostic line (`Code: <reason> | trigger=<trigger> | name=<ErrorClassName> | status=<N> | time=<local time>`), `console.warn`s it with the `[session-diag]` prefix, and appends it to a capped (last 10) list in `sessionStorage`. Allowed fields only — never a token, email, user id, cookie, or env value; callers are responsible for never passing one in, and the shape itself has no field for any of those.
- `src/lib/supabase/auth-error.ts` — `isTransientAuthError` now also classifies HTTP 408 (request timeout) and 429 (rate limited) as transient.
- `src/components/portal/SessionGuard.tsx` — records a diagnostic (`recordSessionDiagnostic`) at the moment of actually locking, and renders it as a small grey line on the lock overlay. Item 5: `confirmSignedOutThenLock` now takes the trigger; for a CONFIRMED server-side error from `getUser()` (trigger `getUser_error`), it skips the local `getSession()` read entirely and goes straight to `refreshSession()` (a real server round trip) — only a plain `SIGNED_OUT` event still tries the cheaper local `getSession()` first.
- `src/app/portal/layout.tsx` — the server-side guard's redirect URL now carries the same non-secret fields (`trigger=server_guard_no_user`, `errName`, `errStatus`) as query params, since it has no `sessionStorage` of its own to write to directly.
- `src/app/login/page.tsx` — on mount, if `?trigger=` is present alongside `?reason=session`, records it into the same `sessionStorage` trail via `recordSessionDiagnostic`, then renders the last 10 diagnostics as a small list below the sign-in form.
- `src/app/portal/PortalShell.tsx` — the redirect-on-confirmed-sign-out branch now also records a diagnostic (`trigger=portal_shell_no_user`) before redirecting. The first-load retry now retries up to 3 times with backoff (3s, 6s, 12s) instead of once; "Retrying…" shows only while an automatic retry is still pending, and "Try again" stays available throughout and resets the retry budget when clicked.
- New/extended tests: `src/lib/supabase/__tests__/auth-error.test.ts` (+1 test, 408/429), `src/lib/supabase/__tests__/session-diagnostics.test.ts` (new, 5 tests), `src/components/portal/__tests__/SessionGuard.test.tsx` (+2 tests: item 5's getSession-skip, and the diagnostic line's content/no-secrets), `src/app/portal/__tests__/layout.test.tsx` (+1 test: redirect URL's diagnostic query params, and the existing redirect-target assertions generalized to match pathname+reason instead of the exact query string), `src/app/login/__tests__/page.test.tsx` (+2 tests: diagnostic trail shown/recorded, none shown with no reason param), `src/app/portal/__tests__/PortalShell.test.tsx` (+1 test: the 3-retry backoff sequence).

**Verification — all four commands (plus SQL checks, unaffected):**
| Command | Result |
|---|---|
| `npx vitest run` | 413 passed, 0 failed (47 files, up from 401) |
| `npx tsc --noEmit` | clean |
| `npm run build` (supabase mode) | succeeded |
| `npx tsx scripts/check-bundle-for-demo-credentials.ts` | PASS |
| `npx tsx scripts/verify-step7/run-checks.mjs` | 418 passed, 0 failed (unchanged — no migration touched) |

Nothing was applied to any live Supabase project. No migration added (0001-0038 stay frozen). Committed locally only — no `git push` performed as part of this addendum, per the explicit "no push" instruction. `.env.local` was never read or printed.
