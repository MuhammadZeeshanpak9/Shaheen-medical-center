# Addendum 34 — receipt "Dr. Dr." fix + Celsius→Fahrenheit label on doctor vitals

## What changed

Two small, unrelated frontend-only cosmetic fixes reported from a screenshot
of a printed prescription and the doctor panel's vitals entry.

1. **`src/app/portal/print/prescription/[visitId]/page.tsx`** — the "Seen by"
   line hardcoded a literal `"Dr. "` prefix before `treatingDoctor.fullName`,
   but every doctor profile's `fullName` already includes "Dr." (e.g. "Dr.
   Imran Shaheen"), producing a duplicated "Dr. Dr." on the printed page.
   Removed the hardcoded prefix — the line now reads `Seen by: {treatingDoctor.fullName}`.
   Grepped all print templates under `src/app/portal/print/` for the same
   pattern; only this one file had it.

2. **`src/components/portal/doctor/VitalsForm.tsx`** — the temperature
   field's label changed from `"Temp (°C)"` to `"Temp (°F)"`, per explicit
   user instruction that this is a label/display-only change. The field key
   (`temperatureC`), input step, validation range
   (`src/lib/validation/vitals.ts`, 30-45), and stored value are all
   unchanged — no unit-conversion math was added, since `temperatureC` is not
   rendered anywhere else in the app (confirmed via grep — not on any print
   page, not in any patient-history view), so no other surface needed
   updating.

3. **`src/components/portal/doctor/__tests__/ConsultationForm.test.tsx`** —
   updated the one test that queried the old label text
   (`screen.getAllByText("Temp (°C)")` → `"Temp (°F)"`); the `temperatureC`
   key/value assertions elsewhere in that file are untouched.

## Verification

| Check | Result |
|---|---|
| `npx vitest run` | 413/413 passed (47 files) — unchanged count |
| `npx tsc --noEmit` | clean |
| `npm run build` (supabase mode) | succeeded |
| `npx tsx scripts/check-bundle-for-demo-credentials.ts` | PASS |

No migration touched (0001-0038 stay frozen); SQL verification script not
re-run since nothing DB-related changed. No `.env.local` read/printed.
Nothing applied to any live Supabase project.

One local commit created; not pushed (standing convention — push only on a
separate, explicit later instruction).
