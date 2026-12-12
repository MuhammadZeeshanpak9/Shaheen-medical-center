# Shaheen Medical Center — Website

Marketing website for Shaheen Medical Center, a polyclinic in Islamabad, Pakistan.
Built by Aurorix Tech.

## Tech stack

- **Next.js** (App Router, TypeScript, `src/` directory, `@/*` import alias)
- **Tailwind CSS v4** (CSS-first config via `@theme` in `globals.css`)
- **Framer Motion** — scroll reveals, stagger, hover/tap micro-interactions, page transitions
- **three / @react-three/fiber / @react-three/drei** — WebGL / 3D hero scene work
- **GSAP** — used selectively for scroll-linked timelines Framer Motion can't cleanly express (e.g. an ECG line drawing tied to scroll position), not used globally
- **clsx** — conditional className composition (via `cn()` in `lib/utils.ts`)
- **lucide-react** — icon set for UI icons outside custom medical iconography
- **ESLint**, **Prettier** + `prettier-plugin-tailwindcss` — linting and formatting

## Folder structure

```
src/
  app/
    layout.tsx          root layout — fonts, metadata, Navbar/Footer
    page.tsx             home
    about/page.tsx
    services/page.tsx
    doctors/page.tsx
    contact/page.tsx
  components/
    layout/              Navbar, Footer
    ui/                   shared small components (Button, Card, SectionHeading, etc.)
    motion/                shared Framer Motion wrapper components (RevealOnScroll, StaggerGroup, etc.)
    three/                 React Three Fiber components (HeroScene, BloodCellField, etc.)
  lib/
    constants.ts          site-wide content constants (clinic info, nav links, service list)
    utils.ts               cn() className helper
  app/globals.css          Tailwind layers + design token CSS variables
```

## Running the dev server

```
npm install
npm run dev
```

Then open http://localhost:3000.

## Design tokens

### Colors

| Token        | Hex       | Usage                                          |
| ------------ | --------- | ----------------------------------------------- |
| `navy`       | `#0A2A4D` | Headings, footer background, deep sections       |
| `blue`       | `#0B5FA8` | Primary actions, links, icons                    |
| `blue-light` | `#4FA8DA` | Secondary accents, gradients                     |
| `sky`        | `#EAF4FC` | Section backgrounds, alternates with white       |
| `teal`       | `#1CA9A0` | Signature accent (ECG/pulse motif only, sparing) |
| `ink`        | `#14213A` | Body text                                        |
| `ink-soft`   | `#4A5B72` | Secondary/muted text                             |
| `line`       | `#D8E6F2` | Borders, dividers                                |

Use as Tailwind utilities: `bg-navy`, `text-sky`, `border-line`, etc.

### Fonts

| Token     | Font           | Weights             | Usage                                    |
| --------- | -------------- | -------------------- | ----------------------------------------- |
| `display` | Fraunces       | 400, 500, 600, 700    | Headlines only, used with restraint       |
| `body`    | Manrope        | 400, 500, 600, 700, 800 | All body copy and UI text              |
| `mono`    | IBM Plex Mono  | 400, 500              | Eyebrow labels, small data/stat text only |

Use as Tailwind utilities: `font-display`, `font-body`, `font-mono`.

Fonts are loaded via `next/font/google` in `src/app/layout.tsx` and exposed as CSS
variables (`--font-display`, `--font-body`, `--font-mono`), which are wired into the
Tailwind theme via `@theme inline` in `src/app/globals.css`.

---

## Staff portal (`/login`, `/portal/*`)

The marketing site above ships alongside an internal clinic management portal for
reception, doctors, pharmacy, and admin. It runs against a mock, in-browser data
layer by default (`NEXT_PUBLIC_DATA_MODE=mock`, the default) — no setup needed to
try it. Switching to the real database is `NEXT_PUBLIC_DATA_MODE=supabase` plus the
Supabase project setup below.

Architecture, business rules, RLS policies, and what has/hasn't been verified yet
are documented in full in [`SCHEMA_REVIEW.md`](./SCHEMA_REVIEW.md) — read that before
touching any migration or RLS policy.

### Supabase project setup (one time, for the real adapter)

1. **Create the project.** In the Supabase dashboard, create a new project for this
   clinic. Region: **Mumbai (ap-south-1)** or **Singapore (ap-southeast-1)** — both
   are the closest regions to Pakistan that Supabase offers; pick whichever shows
   lower latency from the clinic's own network when you test it.
2. **Disable public signups.** Authentication > Providers > Email — turn off "Allow
   new users to sign up". Staff accounts are created only via
   `scripts/create-first-admin.ts` (the very first admin) and thereafter through the
   Admin > Users screen (which calls `/api/admin/users*`, using the service-role key
   server-side). No one ever signs up through a public form.
3. **Apply the migrations**, in order, via the Supabase SQL editor or the Supabase
   CLI (`supabase db push` once the CLI is linked to the project) — every file in
   `supabase/migrations/`, in filename order (`0001_...` through `0013_...`).
4. **Seed the list tables** (symptoms/diagnoses/clinical_signs, from the CSVs in
   `data/`):
   ```
   SUPABASE_URL=https://<project-ref>.supabase.co SUPABASE_SERVICE_ROLE_KEY=<service-role-key> npm run seed-lists
   ```
5. **Create the first admin account:**
   ```
   SUPABASE_URL=https://<project-ref>.supabase.co SUPABASE_SERVICE_ROLE_KEY=<service-role-key> npm run create-first-admin -- <username> "<full name>" <password>
   ```
   Every other staff account (reception/doctor/pharmacy/additional admins) is then
   created by that admin through Admin > Users — never through this script again.
6. **Import medicines**, once the clinic provides its own medicine list as a CSV
   (code, name, units_per_pack, price_per_unit, optional company and
   opening_stock_base_units — see the header comment in
   `scripts/import-medicines.ts` for the exact columns):
   ```
   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm run import-medicines -- <path-to-csv> <admin-username>
   ```
7. Set Admin > Settings (clinic name/address/phone, default consultation fee,
   receipt footer) from the Admin > Settings screen once signed in — migration
   `0013_seed_app_settings.sql` only seeds placeholder values.

### Environment variables

Copy `.env.example` to `.env.local` and fill in the real values from the Supabase
project's Settings > API page:

| Variable | Where it's used | Exposed to browser? |
| --- | --- | --- |
| `NEXT_PUBLIC_DATA_MODE` | `src/lib/data/index.ts` — picks mock vs. real adapter | Yes |
| `NEXT_PUBLIC_SUPABASE_URL` | browser + server Supabase clients | Yes |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | browser + server Supabase clients (RLS-respecting) | Yes |
| `SUPABASE_SERVICE_ROLE_KEY` | `src/lib/supabase/admin.ts`, `/api/admin/users*` routes, CLI scripts — **never** sent to the browser | No |
| `SUPABASE_URL` | CLI scripts only (`seed-lists.ts` etc. run outside Next.js, so they don't get `NEXT_PUBLIC_*` for free from the framework) | No |

**Vercel:** add all of the above under Project Settings > Environment Variables for
the relevant environment(s). `SUPABASE_SERVICE_ROLE_KEY` must be added only as a
server-side variable (never prefixed `NEXT_PUBLIC_`) — Vercel does not expose
non-`NEXT_PUBLIC_` variables to the client bundle, which is exactly what's needed
here.

### Printer setup

Reception's charges receipt (`/portal/print/receipt-reception/[visitId]`, A4) and
pharmacy's medicine receipt (`/portal/print/receipt/[visitId]`, 80mm thermal) and the
prescription (`/portal/print/prescription/[visitId]`, A4) each auto-open the browser
print dialog and also expose a manual "Reprint" button. For a kiosk-style setup where
staff shouldn't see a print dialog at all, run the clinic's browser (on the till/
reception PC) with:

```
chrome.exe --kiosk-printing
```

This silently sends print jobs straight to the OS default printer. Set the A4
printer as default on reception's PC and the thermal (80mm) printer as default on
pharmacy's PC if they're on separate machines; if the same machine handles both,
the browser's page-specific print CSS (`@page` width) in each receipt component
still renders correctly either way, but the OS default printer determines which
physical printer actually receives the job.

### Backups

- **Supabase's own daily backups** are the primary recovery path — this requires the
  **Pro plan** (the Free plan has no automated backups). Enable this in the
  project's Database > Backups settings once the clinic's plan is upgraded.
- **Weekly local backup supplement:** `scripts/backup.ts` exports every table to
  JSON under `backups/<timestamp>/` (git-ignored). Vercel has no built-in cron for
  running an arbitrary script against a database it doesn't host, so this runs
  **on the clinic's own PC**, not on Vercel:
  1. Create a small `.bat` file (or a `.ps1` script) that `cd`s into the project
     checkout and runs:
     ```
     npx tsx scripts/backup.ts
     ```
     with `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` set in that script or in a
     `.env.local` the script loads.
  2. Open **Windows Task Scheduler** > Create Task > Triggers: Weekly, pick a day/time
     (e.g. Sunday 11pm, after clinic hours) > Actions: start the `.bat` file above.
  3. Periodically confirm `backups/` is actually growing and that old backups get
     copied off that PC (an external drive or cloud folder) — a backup that only
     ever lives on the same machine as the thing it's backing up isn't much of a
     backup.
