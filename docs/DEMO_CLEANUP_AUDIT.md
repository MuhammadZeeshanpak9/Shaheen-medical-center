# Demo/placeholder cleanup audit (Addendum 26)

Whole-repo search (`src`, `public`, `scripts`, `docs`, `data`) for: "demo",
"Demo", "mock mode", "mock-mode", "sample", "placeholder", "lorem",
"example.com", "test patient", obviously fake phone numbers/addresses, the
literal strings `admin123`/`reception123`/`doctor123`/`pharmacy123`,
`DemoModeBanner`, `DevTestPanel`, "dev controls". Verified by direct search
and, for the bundle-visibility column, by a real `NEXT_PUBLIC_DATA_MODE=supabase`
build + grep of `.next/static` and `.next/server` (not guessed).

Legend for "Visible in production (supabase-mode) build": **Y** = the exact
text/string was found, by grep, inside the real built output of a
supabase-mode build; **N** = never reachable in that build (mock-only
source file, test file, dev comment, or server-only script); **N (was Y,
fixed)** = confirmed present in the built output before this addendum's fix,
confirmed absent after.

## Findings

| File | Text found | Visible in production build? | Action taken |
|---|---|---|---|
| `src/app/login/page.tsx` | "Demo credentials (mock mode only)" box + admin/reception/doctor/pharmacy passwords, rendered via `DemoCredentialsHint` when `DATA_MODE === "mock"` | N (already alias-excluded) — but still removed per Step 2a's explicit instruction | Removed the component usage and the `DemoCredentialsHint` import from the login page entirely. |
| `src/lib/data/mock/demo-credentials-hint.tsx` + `.excluded.tsx` | Same password list as above | N (bundler-aliased away in supabase mode) | Deleted both files — nothing references them anymore after the login page change, and the matching `next.config.ts` resolveAlias entry for them was removed too. |
| `src/components/portal/DemoModeBanner.tsx` | "DEMO MODE — not real patient data" | **N (was Y, fixed)** — confirmed present in both `.next/static` and `.next/server` in a real supabase-mode build before this fix, despite the `DATA_MODE !== "mock"` runtime guard | Added `src/components/portal/DemoModeBanner.excluded.tsx` stub + a new `next.config.ts` `turbopack.resolveAlias` entry substituting it in supabase-mode builds (same mechanism already used for the mock adapter). Re-built and confirmed the string no longer appears anywhere in the output. |
| `src/components/portal/DevTestPanel.tsx` | "Dev test panel", "Simulate latency (200-400ms)", "Simulate offline", "Simulate failing save", "Reset demo data" | **N (was Y, fixed)** — same confirmed leak as DemoModeBanner, same root cause (runtime-only guard) | Added `src/components/portal/DevTestPanel.excluded.tsx` stub + matching `resolveAlias` entry. Re-built and confirmed the strings no longer appear. |
| `admin123` / `reception123` / `doctor123` / `pharmacy123` (anywhere in the repo) | Literal demo passwords | N everywhere except `src/lib/data/mock/demo-fixtures.ts` (the one file that must define them) and test files / `scripts/check-thermal-page-size.ts` (Playwright script that only drives the mock adapter, never a real deployment) | No change needed — already confirmed by the existing `demo-credentials-unreachable.test.ts` suite and `scripts/check-bundle-for-demo-credentials.ts` that these never reach a supabase-mode build. Extended both per Step 4 (see below). |
| `src/app/(site)/page.tsx` | "Placeholder testimonial" label, rendered above every testimonial card | Y (this is the marketing homepage, always built) | Removed — this was a developer note printed on the live page, not a content placeholder the client needs to fill in. The underlying placeholder *testimonial text* (`src/lib/constants.ts`) is intentionally left in place, flagged in `docs/GO_LIVE_CONTENT_CHECKLIST.md`, since the client must supply real testimonials — removing the data would just delete the section. |
| `src/app/(site)/page.tsx` | Hero stat values "5+", "5k+", "6", "24/7" | Y | Left in place (real-looking content, not a dev note) but flagged in `docs/GO_LIVE_CONTENT_CHECKLIST.md` for the client to confirm/correct, since "24/7 Emergency Aid" in particular is not claimed anywhere else on the site. |
| `src/lib/constants.ts` | `testimonials` array marked `isPlaceholder: true`, with a pre-existing `// TODO: client to provide real patient testimonials` comment | Y (the placeholder quote/author text itself renders on the page) | Left in place — already correctly flagged as a structural placeholder; listed in `docs/GO_LIVE_CONTENT_CHECKLIST.md`. |
| `docs/FIRST_RUN.md` §8 | "TODO: the test-data cleanup query is supplied separately..." | N (markdown doc, not shipped) | No change — this is operational guidance for the client's own go-live process, not UI text. |
| `scripts/check-thermal-page-size.ts` | `admin123`/`reception123`/`doctor123`/`pharmacy123` used as mock sign-in credentials | N (dev-only script, runs against the mock adapter in a Playwright session, never touches a real deployment or reads real env vars) | No change — these are intentional fixture logins matching `demo-fixtures.ts`, not a leaked real credential. |
| `src/app/api/admin/users/route.ts`, `.../reset-password/route.ts` | Password minimum was 8 characters, no check against username | N/A (not demo text — a security-strength gap) | Raised minimum to 10 characters and added a check rejecting a password equal to the username, in both routes, per Step 2c. |
| Various `src/**/__tests__/*.test.tsx` | `mockAdapter`, `resetDemoData`, demo fixture data | N (test files, never shipped) | No change needed. |
| `src/lib/data/mock/*.ts` (`store.ts`, `demo-fixtures.ts`, `dev-controls.ts`, `ids.ts`, `adapter.ts`) | Various "mock"/"demo" identifiers and comments | N (mock-only source, excluded from supabase-mode builds via `resolveAlias` for the adapter; the others are never imported by any production code path) | No change needed. |
| `src/components/layout/Footer.tsx`, `Navbar.tsx` | — | N/A | Scanned, no demo/mock/sample/placeholder/lorem text found. All content is real (clinic name, nav links, phone, WhatsApp, vendor credit). |
| Page titles/meta (`layout.tsx`, every `(site)/*/page.tsx`) | — | N/A | Scanned, no demo/mock/sample/placeholder/test wording found in any `<title>` or meta description. |
| Empty-state / error messages across the staff portal | — | N/A | Scanned (`TodayVisitsList`, `WalkinBillsList`, `DoctorSeenPatientsTab`, `PatientHistoryPanel`, `CsvImportTool`, etc.) — all neutral ("No visits yet today", "No patients found", "No data rows found in this file"), no demo/mock/test/sample wording. |
| `scripts/` (incl. `scripts/verify-step7/`) | — | N/A | Scanned for any credential or ID resembling a real account; only mock/fixture values and env-var reads found. No change needed. |

## Summary by category

- **Demo credentials visible in a production build**: 0 after this cleanup (2 were found and fixed — `DemoModeBanner` and `DevTestPanel`'s own UI text, not actual passwords; no literal password string was ever found in a built supabase-mode bundle).
- **Demo/dev-only UI text removed from a user-visible page**: 1 ("Placeholder testimonial" label on the homepage).
- **Structural placeholders correctly left in place, now tracked for the client**: testimonials (2 cards) and 4 hero stat values — see `docs/GO_LIVE_CONTENT_CHECKLIST.md`.
- **Security hardening unrelated to demo text**: password minimum raised 8 → 10 chars, plus a new "password must not equal username" check, on both the create-user and reset-password admin routes.
- **Files deleted**: `src/lib/data/mock/demo-credentials-hint.tsx`, `src/lib/data/mock/demo-credentials-hint.excluded.tsx`.
- **Files added**: `src/components/portal/DemoModeBanner.excluded.tsx`, `src/components/portal/DevTestPanel.excluded.tsx`, this file, `docs/GO_LIVE_CONTENT_CHECKLIST.md`.
