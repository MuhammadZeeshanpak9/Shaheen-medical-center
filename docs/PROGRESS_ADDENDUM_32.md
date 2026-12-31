# Addendum 32 — progress log

Resume point for this addendum if the session resets. Append one entry per
finished stage; never remove prior entries. No secrets or personal data.

## Single stage — stop panels from redirecting/locking on a TRANSIENT auth check failure — DONE

**Files changed:**
- `src/lib/supabase/auth-error.ts` (new) — `isTransientAuthError(error)`: classifies an auth error as TRANSIENT (retry, never sign out — `isAuthRetryableFetchError`, a non-AuthError thrown exception, or `status === 0`/`status >= 500`) vs. CONFIRMED (treat as signed out — `isAuthSessionMissingError`, or any other auth error, i.e. a non-retryable 4xx). Confirmed both `isAuthRetryableFetchError` and `isAuthSessionMissingError` are real, exported functions in the installed `@supabase/supabase-js@2.120.0`.
- `src/lib/data/supabase/adapter.ts` (`getCurrentUser`) — no longer collapses a TRANSIENT `auth.getUser()` failure into `ok(null)`; returns an error `Result` instead. A CONFIRMED no-session response (`AuthSessionMissingError`, or a clean no-user/no-error response) still returns `ok(null)` exactly as before — a real sign-out is unaffected.
- `src/app/portal/PortalShell.tsx` — now reads `error`/`refetch` from `useCurrentUser()`. Redirects to `/login?reason=session` ONLY when `!user && !error` (a confirmed sign-out); on a lookup error with no prior user, shows a small "Couldn't verify your session. Retrying…" state with a manual "Try again" button and one automatic retry after 3s. A user that already loaded successfully once keeps rendering through any later error, unchanged (existing `useContractQuery` Addendum 22 behavior).
- `src/app/portal/layout.tsx` — the server-side guard retries `getUser()` once ONLY for a TRANSIENT error before redirecting; a CONFIRMED no-session response (including `AuthSessionMissingError`) redirects immediately, with no retry delay for a real sign-out.
- `src/components/portal/SessionGuard.tsx` — `recheckOnVisible` and the `onAuthStateChange` handler now classify every auth error: a TRANSIENT error schedules one retry (5s) instead of locking; a CONFIRMED no-session response (or a `SIGNED_OUT` event) runs one more `getSession()`/`refreshSession()` confirmation step before actually locking as `"signed_out"` — gives a borderline sleeping-tab-wake race one chance to self-heal. Added a `window` `"online"` listener triggering the same recheck. The cross-tab "different user" lock (Addendum 23 G4) is unchanged.
- New/extended tests: `src/lib/supabase/__tests__/auth-error.test.ts` (new, 6 tests), `src/lib/data/supabase/__tests__/getCurrentUser.test.ts` (new, 4 tests), `src/app/portal/__tests__/PortalShell.test.tsx` (+2 tests), `src/app/portal/__tests__/layout.test.tsx` (+3 tests), `src/components/portal/__tests__/SessionGuard.test.tsx` (extended mock + 3 new tests, 1 existing test adjusted for the new confirmation step).

## Diagnosis — findings (CONFIRMED vs HYPOTHESIS)

**1. Every place that can end/lock a session or redirect to `/login`:** `SessionGuard` (`onAuthStateChange`, `recheckOnVisible`), `PortalShell` (`!user` redirect), `layout.tsx` (server guard), `proxy.ts`, `TopBar`'s sign-out, the adapter's `signOut`/`getCurrentUser`, `useContractQuery`, realtime, `_auth.ts`. Full file+line citations captured in the plan file for this addendum.

**1a/1b (amendment — the actual source of the reported symptom, CONFIRMED):** the message the user actually saw ("Your session has ended or your account is not active...") is the `?reason=session` message from `PortalShell`/`layout.tsx`, not `SessionGuard`'s overlay. `getCurrentUser()` discarded `auth.getUser()`'s `error` and returned `ok(null)` for BOTH a real sign-out and a TRANSIENT failure — indistinguishable to every caller. The most frequent real-world trigger: every print flow in this app (`doctor/page.tsx`, `pharmacy/page.tsx`, `ChargesEditor.tsx`, `TodayVisitsList.tsx`, `VisitDetailsPanel.tsx`, `WalkinBillsList.tsx`) opens a brand-new tab via `window.open(..., "_blank")` or `target="_blank"` — each one is a fresh `layout.tsx`/`PortalShell` mount with zero prior successful load, so a single transient network blip during that one check had no fallback at all.

**1c (CONFIRMED, not a bug):** `proxy.ts`'s cookie forwarding already matches the standard `@supabase/ssr` middleware pattern exactly — `request.cookies.set` then rebuild `response = NextResponse.next({ request })` then `response.cookies.set` — so `layout.tsx`'s server client correctly sees refreshed cookies from the same request. No change made here.

**2-3 (HYPOTHESIS, consistent with the fix applied):** a sleeping/backgrounded tab's `autoRefreshToken` can be delayed past expiry by browser timer throttling; the very next `getUser()` check (on wake, or a brand-new tab's first load) can race that catch-up refresh and surface as a TRANSIENT error — which the fix now retries instead of treating as a sign-out.

**4. Supabase dashboard settings to check (names only):** Auth → Settings → "JWT expiry limit"; "Refresh token reuse interval"/rotation settings; "Time-box user sessions" / "Inactivity timeout" (if either is enabled, an observed sign-out after a fixed duration may be intentional policy, not a bug); Auth → Logs for `token_refreshed` failures and `400`/`401` on `/auth/v1/token?grant_type=refresh_token` around the reported times.

**5 (corrected scope, same-browser only, HYPOTHESIS):** every device/browser has its own independent session and refresh token — no cross-device race. The real same-browser scenario: opening a print tab (`window.open`) runs `proxy.ts` fresh on that new tab's own navigation, which can rotate the refresh token; if an OLDER tab's in-memory client still holds the previous (now-rotated-away-from) token when its own next scheduled refresh fires, that refresh can be rejected as token reuse, depending on the dashboard's reuse-detection setting (item 4). Not confirmable further from static code — needs the Auth Logs check.

**Verification — all five commands:**
| Command | Result |
|---|---|
| `npx vitest run` | 401 passed, 0 failed (46 files, up from 383) |
| `npx tsc --noEmit` | clean |
| `npm run build` (supabase mode) | succeeded |
| `npx tsx scripts/check-bundle-for-demo-credentials.ts` | PASS |
| `npx tsx scripts/verify-step7/run-checks.mjs` | 418 passed, 0 failed (unchanged — no migration touched) |

Nothing was applied to any live Supabase project. No migration added (0001-0038 stay frozen). Committed locally only — no `git push` performed as part of this addendum, per the explicit "no push" instruction.
