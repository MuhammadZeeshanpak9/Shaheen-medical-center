# First run on a new, real Supabase project

This document does not execute anything itself — every step below is for
you to run by hand, not something Claude Code runs on your behalf.

Follow `docs/APPLY_MIGRATIONS.md` first (migrations 0001–0030, in order,
plus its manual steps section) before anything here. This document picks up
once the schema is applied and the app can actually talk to the project.

## 1. Environment variables

Copy `.env.example` to `.env.local` and fill in the real values — see that
file's own comments for where each one comes from (Supabase dashboard →
Project Settings → API) and which of the app vs. the `scripts/*.ts` CLI
tools reads it. Set `NEXT_PUBLIC_DATA_MODE=supabase` for a real deployment;
leave it unset (or `mock`) only for local demo/UI work with no real data.

**On Vercel, set `NEXT_PUBLIC_DATA_MODE=supabase` in Environment Variables
before the first deploy.** A production build now refuses to build on
purpose without it (`next.config.ts`'s build-mode fail-safe) — this is
deliberate, to stop a real deploy from silently shipping in mock mode (demo
credentials, fake in-memory data) if the variable is ever forgotten. Set it
for **every environment you build — Production AND Preview** — Vercel's
environment-variable scoping can differ per environment, and a Preview
deployment without it will fail the same guard on purpose. `ALLOW_DEMO_BUILD`
is the guard's only escape hatch and exists purely for a deliberate, local,
one-off demo build — it must **never** be set in Vercel or on any real
deployment.

`.env.local` is already covered by `.gitignore` — confirmed via:

```
$ git check-ignore -v .env.local
.gitignore:36:.env*	.env.local
```

— so it will never be committed as long as you don't rename it or force-add
it. Never commit it, and never paste its contents anywhere outside your own
terminal/editor.

The `send-whatsapp-reminders` Edge Function needs five more secrets
(`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM`,
`TWILIO_CONTENT_SID_1H`, `TWILIO_CONTENT_SID_24H`) plus `CRON_SECRET` — these
are **not** in `.env.example` because they're Edge-Function-only secrets set
via `supabase secrets set` / the dashboard's Secrets tab, never read by the
Next.js app itself. See `docs/EDGE_FUNCTION_DEPLOY.md` for the full list and
both deployment methods. Skip this entirely until the clinic is ready to
send WhatsApp reminders.

## 2. Create the first admin account

Every staff account after the first is created through the **Admin → Users**
screen in the app itself (which calls `/api/admin/users`, requiring an
existing admin session) — there is no bootstrap script for those. But that
screen needs an admin to already be logged in, so the very first admin has
to be created directly against the database:

```
SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/create-first-admin.ts <username> <full-name> <password>
```

Use a strong, unique password here — this is a real account on a real
project, not a demo credential. Log in with it once to confirm it works,
then create the rest of the clinic's staff accounts (reception, doctors,
pharmacy) from **Admin → Users**.

## 3. Set the default consultation fee

**Admin → Settings** has a "Default consultation fee" field. Set this before
reception starts registering real visits — it's the fee applied unless a
visit's charges are edited by hand.

## 4. Upload tests and walk-in services

- **Admin → Lists** manages the symptoms/diagnoses/tests typeahead lists
  doctors use during consultations. Symptoms and diagnoses are added one at a
  time; the real project starts with zero of everything, including tests.
- For the **tests** list specifically, Admin → Lists → Tests has an
  "Import tests from CSV" tool — download its template, fill in `name`
  (required), `price_per_test` (optional), and `code` (optional — left blank,
  a code is generated automatically). It previews every row before anything
  is written, only inserts new tests or updates an existing test's price,
  and never deletes or deactivates anything. This is the fastest way to load
  a clinic's full test catalogue on day one instead of adding tests one by
  one.
- **Admin → Walk-in services** manages the walk-in service catalog (name +
  price) used by reception/pharmacy when billing a walk-in customer who
  isn't a registered patient visit.

Populate all three before the clinic's first real day of use, or doctors and
reception will be typing free-text "Other" entries for everything.

## 5. Printing

See `docs/PRINTING.md` for prescription/receipt letterhead setup — this is
independent of the database and can be done at any time, but do it before
go-live since it affects what patients are handed at the front desk.

## 6. Realtime — confirm "Allow public access" is OFF

Already covered in `docs/APPLY_MIGRATIONS.md` section 2a — re-confirm it here
before go-live, since a project left with public access ON exposes every
Realtime channel (Postgres Changes and Broadcast alike) to unauthenticated
joins regardless of how well-scoped the RLS policies underneath are.

## 7. Supabase plan and backups

Use the **Pro plan**, not Free — Free-tier projects pause after a week of
inactivity and have no point-in-time recovery. Confirm Supabase's own daily
backups are enabled (Pro includes them), and separately run
`scripts/backup.ts` on a schedule (see that script's own header comment for
the Windows Task Scheduler setup) as a clinic-local supplement, not a
replacement.

## 8. Test-data cleanup before go-live

TODO: the test-data cleanup query is supplied separately and must be run
(preview counts first) before go-live.

## 9. Before deploying: scan the production bundle for demo credentials and UI

Run `npx tsx scripts/check-bundle-for-demo-credentials.ts` before every real
deploy. It builds the app in supabase mode with placeholder env values and
fails if any literal demo password string, or any demo/dev-only UI text
(`DemoModeBanner`'s banner, `DevTestPanel`'s panel, "mock mode"/"Demo mode",
`lorem ipsum`), shows up anywhere in the shipped `.next/static` or
`.next/server` output — re-run it after changing `src/lib/data/index.ts`,
`next.config.ts`'s `turbopack.resolveAlias`, `DevTestPanel.tsx`,
`DemoModeBanner.tsx`, or `login/page.tsx`, since any of those are where a
future change could reintroduce the leak this script exists to catch.

The `resolveAlias` mock-exclusion protection only applies to the default
Turbopack build — real deploys must never use `next build --webpack`. This
scan script, not the `resolveAlias` config, is the final authority regardless
of which build tool is used.

## 10. Mock-mode login credentials — local development only

The mock adapter (`NEXT_PUBLIC_DATA_MODE` unset or `mock`) seeds five
fixture accounts for local UI development and the test suite —
`src/lib/data/mock/demo-fixtures.ts`'s `DEMO_CREDENTIALS`: `admin`,
`reception`, `doctor1`/`doctor2`, and `pharmacy`, each with a `*123`
password. **These are fixture logins for local mock-mode development and
the 330-test vitest suite only — never use them, or passwords shaped like
them, on a real project.** They are structurally unreachable from a
supabase-mode build (see `next.config.ts`'s `turbopack.resolveAlias` and
`src/lib/data/mock/__tests__/demo-credentials-unreachable.test.ts`), are no
longer shown anywhere in the UI (the login page's old "Demo credentials"
hint box was removed in Addendum 26), and `check-bundle-for-demo-credentials.ts`
fails the build if any of them ever leaks into shipped output. Real staff
accounts are created only via **Admin → Users** (or
`scripts/create-first-admin.ts` for the very first admin) with a password
you choose yourself — see section 2 above.
