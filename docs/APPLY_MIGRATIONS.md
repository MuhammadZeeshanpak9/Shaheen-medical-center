# Applying migrations to a real Supabase project

**This procedure is for a DEV/staging Supabase project first.** Nothing in
this repo has been applied to any live Supabase project yet — every
migration below has only ever been validated locally against an in-memory
PGlite database via `scripts/verify-step7/run-migrations.mjs` and
`scripts/verify-step7/run-checks.mjs`. Do not point these at a production
project until a dev/staging run has gone cleanly through every step on this
page, including the hand-run smoke test at the bottom.

**Real patient data must not enter any project until BOTH of these are
true: migration `0017_close_direct_write_and_column_leak_holes.sql` has been
applied (it's what locks down direct writes to `patients`/`visits`/
`medicines` and adds the canonical-phone CHECK), AND the Realtime "Allow
public access" dashboard setting has been disabled (section 2a below).**
Before that point, a project is not safe to hold anything beyond fixture/test
data.

Run each migration **separately** (one `.sql` file per SQL editor run, in
order), never concatenated into one paste. Several migrations use `do $$
... $$` blocks and `create or replace function` statements that depend on
objects created by the migration immediately before them; concatenating
hides exactly which statement failed if something goes wrong partway through.

## 1. Migrations 0014 onward — one at a time, in order

**For every file below: open a new SQL Editor tab, paste the whole file,
press Run, expect Success. If there is any error, stop, copy the exact
error text, do not run the next file.**

Note: the SQL Editor only displays the result of the **last** statement in a
run, so if a file's final verification `select` isn't what you need to see,
or you want to re-check it later, just paste that one `select` by itself in
its own run — every verification query below is written to work standalone.

Migrations 0001-0013 are Step 7's original base — apply them first, in
filename order, the same way (not detailed line-by-line here since they
predate every addendum this doc is about).

---

**`0014_discount_and_whatsapp_reminders.sql`** — Pharmacy discount support +
the WhatsApp follow-up reminder system (table, enums, `dispense_visit`
rewrite, `update_settings` rewrite).
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: first query returns 9 rows (column names:
`created_at`, `error_message`, `id`, `kind`, `patient_id`, `scheduled_for`,
`sent_at`, `status`, `visit_id`); second query returns 1 row
(`medicine_subtotal`).
If there is any error, stop, copy the exact error text, do not run the next file.

---

**`0015_whatsapp_reminders_cron.sql`** — Schedules the reminder-sending Edge
Function via pg_cron/pg_net. **Can be skipped entirely while WhatsApp
reminders stay off** — see the item-3 analysis in this file's own header
comment; nothing later depends on it. If you do apply it, the dashboard-only
steps inside are clearly delimited (`======== DASHBOARD-ONLY ... ========`)
and are optional/independent of the rest of the file — see section 2c below
for the Edge Function deployment details.
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: 3 rows (`pg_cron`, `pg_net`, `supabase_vault`)
on a real Supabase project, or 0 rows if you skipped this file or are
testing locally — both are correct, not an error.
If there is any error, stop, copy the exact error text, do not run the next file.

---

**`0016_whatsapp_hardening_and_discount_ceiling.sql`** — Hardens reminders
(atomic claim, staleness/stuck-row cleanup, `sending` status, Twilio message
sid storage) and adds the pharmacy discount ceiling setting.
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: first query returns 2 rows (`claimed_at`,
`twilio_message_sid`); second returns 1 row (`max_discount_percent`); third
returns 3 rows (`claim_whatsapp_reminders`, `expire_stale_whatsapp_reminders`,
`fail_stuck_whatsapp_reminders`).
If there is any error, stop, copy the exact error text, do not run the next file.

---

**PRE-CHECK before `0017`** — run this first if the database already has
patient rows (skip if this is a fresh database):

```sql
select id, patient_code, phone from patients where phone !~ '^92[0-9]{9,10}$';
```

Expect zero rows. If it returns rows, fix each one (re-normalize the phone
through `normalizePkPhone()`'s logic) before proceeding — `0017` adds a CHECK
constraint that validates every existing row and will fail outright otherwise.

**`0017_close_direct_write_and_column_leak_holes.sql`** — Closes remaining
direct-table-write and column-leak paths (adds `is_pharmacy_visible_visit()`,
the canonical-phone CHECK, locks down direct writes to `visits`/`medicines`/
`patients`/`visit_charges`).
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: first query returns 1 row
(`is_pharmacy_visible_visit`'s argument list); second returns 1 row
(`patients_phone_canonical_format`).
If there is any error, stop, copy the exact error text, do not run the next file.

---

**`0018_walkin_bills_core.sql`** — Walk-in bills core schema + RLS (includes
the Addendum 15 fix making `bill_items_select`/`pharmacy_bill_view` correct
for pharmacy reading ordinary visit bills again).
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: first query returns 1 row (`walkin_bill_code`);
second returns 1 row (`bill_voids`); third returns 1 row (`pharmacy_bill_view`).
If there is any error, stop, copy the exact error text, do not run the next file.

---

**Run `0019` and `0020` back to back** — `0020` supersedes `0019`'s
`create_walkin_bill` body and depends on `walkin_services`, which `0020`
itself creates. Applying `0019` and stopping leaves `create_walkin_bill` in a
stale, pre-pricing-fix state.

**`0019_walkin_bill_rpcs.sql`** — Original `create_walkin_bill` /
`void_walkin_bill` RPCs (`create_walkin_bill`'s body here is superseded by
`0020` — see this file's own "SUPERSEDED" header note; `void_walkin_bill`'s
body here IS the live one).
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: 1 row each for `create_walkin_bill` and
`void_walkin_bill` (their argument lists — `create_walkin_bill`'s here is the
STALE pre-0020 signature, expected to be superseded immediately below).
If there is any error, stop, copy the exact error text, do not run the next file.

**`0020_walkin_services_catalog.sql`** — Walk-in services catalog (table +
5 admin RPCs) and the LIVE `create_walkin_bill` (includes the Addendum 15
pricing/idempotency fixes and the Addendum 16 JSON-null robustness fix).
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: first query returns 1 row (`walkin_services`);
second returns 1 row — `create_walkin_bill`'s CURRENT argument list (this is
the one that actually runs from here on).
If there is any error, stop, copy the exact error text, do not run the next file.

---

**`0021_walkin_settings_print_format.sql`** — "Walk-in bill default print
format" admin setting (adds the column, extends `update_settings` to 8 args).
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: first query returns 1 row (`default: 'thermal'::text`);
second returns 1 row — `update_settings`'s 8-argument list (superseded by
`0022`'s 9-argument version immediately below, which is expected).
If there is any error, stop, copy the exact error text, do not run the next file.

---

**`0022_print_letterhead_setting.sql`** — "Print letterhead (header/footer)
on A4" admin setting (adds the column, extends `update_settings` to 9 args —
the final signature as of this addendum).
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: first query returns 1 row (`default: true`);
second returns 1 row — `update_settings`'s current 9-argument list.
If there is any error, stop, copy the exact error text, do not run the next file.

---

**Run `0023` and `0024` back to back** — `0024` adds the RPCs that write to
the table `0023` creates; applying `0023` alone leaves no way to populate or
read the ledger at all.

**`0023_receivable_entries.sql`** — Addendum 17, Part A1 (amount check
relaxed by Addendum 20, item 1): the append-only `receivable_entries` ledger
table (due/payment/writeoff rows, scoped to `charges`/`medicine`/`walkin`).
`amount` allows up to 2 decimal places (`amount = round(amount, 2)`), not
whole rupees only — medicine totals with per-unit paise pricing or a
percentage discount genuinely produce fractional amounts. No
INSERT/UPDATE/DELETE policy exists for any role — every write happens through
a `SECURITY DEFINER` RPC in `0024`, and there's no base-table SELECT policy
either (reads only ever go through `get_balance`, also in `0024`), so this
file on its own leaves the table completely inert — that's expected, not a
hole.
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: 1 row — `table_name: 'receivable_entries'`,
`constraint_name: 'receivable_entries_identity_shape'`.
If there is any error, stop, copy the exact error text, do not run the next file.

**`0024_receivable_rpcs.sql`** — Addendum 17, Part A2-A4, fixed in place by
Addendum 20, items 1/2/4a: adds `p_amount_received` to
`finalize_charges`/`dispense_visit`/`create_walkin_bill` (each old overload
is explicitly `DROP FUNCTION`'d first, then re-created, then its EXECUTE
grants are explicitly re-applied — never relying on `CREATE OR REPLACE` alone
across an arity change), adds the matching ledger writes at each of those
three billing points, re-creates `void_walkin_bill` (signature unchanged) to
auto-write-off any outstanding walk-in balance when the bill is voided, and
adds three new RPCs: `get_balance`, `receive_pending_payment`,
`write_off_pending`. All received/amount validations accept up to 2 decimal
places (not whole numbers only). `finalize_charges` no longer double-counts
on a re-finalize: it now posts only the delta between the revised total and
what was already posted as `due` for that visit — a lower revised total is
rejected if the patient's charges balance doesn't cover the reduction.
`receive_pending_payment`/`write_off_pending` take a
`pg_advisory_xact_lock` on scope+identity before reading the balance, so two
simultaneous payments can't both read a stale balance and both succeed.
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: 6 rows, one each for `create_walkin_bill`,
`dispense_visit`, `finalize_charges`, `get_balance`, `receive_pending_payment`,
`write_off_pending` (alphabetical), each with an argument list that includes
`p_amount_received` (first three) or the balance/payment params (last three).
If there is any error, stop, copy the exact error text, do not run the next file.

**`0025_patient_history.sql`** — Addendum 17, Part B (clamp added by
Addendum 20, item 4b): adds
`get_patient_history(p_patient_id, p_limit default 20, p_before default null)`
— any doctor (cross-doctor, not just the one who treated a given visit) or
admin may call it; FORBIDDEN for reception/pharmacy. Returns only FINISHED
visits (`status in ('prescribed','dispensed')`), newest first, with
pagination via `p_before`. `p_limit` is clamped to the range 1-50 rather than
rejected outside it (0, a negative number, or an absurdly large number all
get a sane page size instead of an error). Never selects `consultation_fee`,
bills, receipt numbers, or any money column.
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: 1 row — `proname: 'get_patient_history'`,
`args` including `p_patient_id uuid, p_limit integer DEFAULT 20, p_before
timestamp with time zone DEFAULT NULL::timestamp with time zone`.
If there is any error, stop, copy the exact error text, do not run the next file.

**`0026_patient_history_audit.sql`** — Addendum 17, Part B: adds
`mark_patient_history_viewed(p_patient_id)` — writes exactly one
`audit_log` row of action `'patient_history_viewed'` per call. Kept as a
separate RPC from `get_patient_history` (0025) specifically so pagination
("show more") calls to that function never add extra audit rows — only the
UI's one "panel opened" call to this RPC does. Same doctor/admin-only role
check as 0025.
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: 1 row — `proname:
'mark_patient_history_viewed'`, `args: 'p_patient_id uuid'`.
If there is any error, stop, copy the exact error text, do not run the next file.

**`0027_doctor_visit_stats.sql`** — Addendum 17, Part C, rewritten in place
by Addendum 20, item 3 to fix a timezone bug: the original version converted
`now()` to Karachi local time with `at time zone 'Asia/Karachi'` (producing a
naive `timestamp`) and then applied `at time zone 'Asia/Karachi'` to that
naive value AGAIN for each period boundary — the same conversion applied
twice in the same direction, shifting the result by a further 5 hours and
corrupting day/week/month boundaries. The fix isolates all calendar math
(`date_trunc` on day/week/month, `+1 day`, `+7 days`, `+1 month`) to plain
naive `timestamp` variables representing Karachi wall-clock time, and applies
`at time zone 'Asia/Karachi'` exactly once per boundary, converting naive
Karachi-local time to a real `timestamptz`. A new helper function,
`stats_period_bounds(p_period, p_as_of default null)`, computes and returns
the four boundaries (current period start/end, previous period start/end) —
`doctor_visit_stats` calls it internally, and it can also be called directly
to self-check the boundary math with a fixed instant. `doctor_visit_stats`
gained a third parameter, `p_as_of timestamptz default null` (null = `now()`),
purely for deterministic testing — omitting it behaves exactly as before.
Visit and unique-patient counts for the selected period
(`day`/`week`/`month`, Asia/Karachi boundaries, weeks start Monday) plus the
same two numbers for the previous equivalent period. A doctor caller always
gets their own numbers regardless of `p_doctor_id`; admin may pass any doctor
id, or `NULL` for all doctors combined. Counts a visit once it is FINISHED
(`status in ('prescribed','dispensed')`), bucketed by `prescribed_at`.
FORBIDDEN for reception/pharmacy.
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: the file's own verification section runs the
addendum's deterministic self-check for `p_as_of = '2026-12-17 00:10:00+05'`
and shows the day/week/month boundaries alongside the expected values in a
comment (day: 2026-12-17 00:00+05 to 2026-12-18 00:00+05; week (Monday-start):
2026-12-14 to 2026-12-21; month: 2026-12-01 to 2027-01-01) — **actually
compare the printed boundaries against the comment's expected values on this
real Supabase project**, since this is the one piece of math PGlite cannot
be fully trusted to confirm identically (see the file's header comment for
what WAS directly re-verified on the local PGlite harness: the named zone
`'Asia/Karachi'` converts correctly in both directions there too, but
re-confirming on real Postgres is cheap and worth doing once). The final
query in this file also returns 2 rows — `proname: 'doctor_visit_stats'`,
`args` including `p_period text, p_doctor_id uuid DEFAULT NULL::uuid,
p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone`, and
`proname: 'stats_period_bounds'`, `args: 'p_period text, p_as_of timestamp
with time zone DEFAULT NULL::timestamp with time zone'`.
If there is any error, stop, copy the exact error text, do not run the next file.

**`0028_start_consultation_idempotent.sql`** — Addendum 19: fixes
`start_consultation` raising `INVALID_TRANSITION` ("cannot move visit from
in_consultation to in_consultation") on a legitimate re-entry — a double
click, a React dev-mode double-invoke, or a refresh calling it a second time
on a visit the SAME doctor already started. That specific case is now a
successful no-op (no state change, no second audit row). A different doctor
calling it on that same in-progress visit still gets `FORBIDDEN`, and every
other status still raises `INVALID_TRANSITION` exactly as before.
Open a new SQL Editor tab, paste the whole file, press Run, expect Success.
Expected verification result: 1 row — `proname: 'start_consultation'`,
`args: 'p_visit_id uuid'`.
If there is any error, stop, copy the exact error text, do not run the next file.

---

## 1a. Quick-reference table

| # | File | What it does |
|---|------|---------------|
| 14 | `0014_discount_and_whatsapp_reminders.sql` | Pharmacy discount support + WhatsApp follow-up reminder system |
| 15 | `0015_whatsapp_reminders_cron.sql` | Schedules the reminder-sending Edge Function via pg_cron/pg_net — **optional/skippable while WhatsApp is off** |
| 16 | `0016_whatsapp_hardening_and_discount_ceiling.sql` | Hardens reminders + adds the discount ceiling setting |
| 17 | `0017_close_direct_write_and_column_leak_holes.sql` | Closes remaining direct-write/column-leak paths; **requires the pre-check query above** |
| 18 | `0018_walkin_bills_core.sql` | Walk-in bills core schema + RLS (includes Addendum 15 RLS fixes) |
| 19 | `0019_walkin_bill_rpcs.sql` | Original `create_walkin_bill`/`void_walkin_bill` RPCs (superseded by 0020 for `create_walkin_bill`) — **apply 0019 and 0020 back to back** |
| 20 | `0020_walkin_services_catalog.sql` | Walk-in services catalog + the live `create_walkin_bill` (includes Addendum 15/16 pricing/idempotency fixes) |
| 21 | `0021_walkin_settings_print_format.sql` | "Walk-in bill default print format" admin setting |
| 22 | `0022_print_letterhead_setting.sql` | "Print letterhead on A4" admin setting |
| 23 | `0023_receivable_entries.sql` | Pending/partial-payments ledger table (`receivable_entries`) — amount allows up to 2 decimals (Addendum 20) — inert on its own, **apply 0023 and 0024 back to back** |
| 24 | `0024_receivable_rpcs.sql` | Adds `p_amount_received` to `finalize_charges`/`dispense_visit`/`create_walkin_bill`, their ledger writes, `void_walkin_bill`'s auto-write-off, and `get_balance`/`receive_pending_payment`/`write_off_pending` — fractional amounts, delta-based re-finalize, and an advisory lock on pending payments (Addendum 20) |
| 25 | `0025_patient_history.sql` | `get_patient_history` — cross-doctor/admin read of a patient's FINISHED visits, no money fields, paginated, `p_limit` clamped to 1-50 (Addendum 20) |
| 26 | `0026_patient_history_audit.sql` | `mark_patient_history_viewed` — one `audit_log` row per history-panel open |
| 27 | `0027_doctor_visit_stats.sql` | `doctor_visit_stats` — per-doctor visit/unique-patient counts by day/week/month, with a previous-period comparison; timezone bug fixed and `p_as_of`/`stats_period_bounds` added (Addendum 20) |
| 28 | `0028_start_consultation_idempotent.sql` | `start_consultation` — a repeat call by the same doctor on a visit already `in_consultation` is now a no-op instead of `INVALID_TRANSITION` |

## 2. Manual steps (not run by any `.sql` file)

These are steps the migrations deliberately leave as manual SQL-editor /
dashboard / CLI actions, because PGlite (the local validation harness) can't
exercise them and some require values (project ref, secrets) that don't
belong in a committed file.

### 2a. Realtime — disable "Allow public access"

Migration `0017_close_direct_write_and_column_leak_holes.sql` drops the old
custom `supabase_realtime_visits` publication, adds `visits` to the real
`supabase_realtime` publication (for doctor/reception, who already have
base-table `SELECT` via RLS), and gives pharmacy its queue updates through a
private Broadcast channel instead (`realtime.send` fired from a trigger on
`visits`, topic `pharmacy-queue`, authorized by RLS on `realtime.messages`) —
not through Postgres Changes at all, since pharmacy has no base-table
`SELECT` on `visits` for Postgres Changes to deliver.

After applying migration 0017, go to **Supabase Dashboard → Realtime →
Settings** and turn **OFF** "Allow public access" — this restricts every
channel (Postgres Changes and Broadcast alike) to authenticated users whose
RLS policies actually grant them the row/topic in question, so leaving it on
is a real exposure regardless of how well-scoped the publication or the
`realtime.messages` policies are.

The pharmacy queue also polls every ~10 seconds as a fallback, independent of
whichever Realtime path is active — so a missed or delayed Broadcast event
never leaves it stale for more than that interval.

Migration `0030_realtime_visits_channel_policy.sql` (Addendum 18) closes a gap
left after turning off "Allow public access": the doctor/reception/admin
`visits-changes-<userId>` channel (`src/lib/data/supabase/realtime.ts`) is now
also a private channel with its own RLS policy on `realtime.messages`,
mirroring the pharmacy-queue policy from 0017 — with public access off,
Supabase rejects a non-private channel join outright, Postgres Changes
included, so this channel needed the same treatment pharmacy's Broadcast
channel already had. Both the doctor/reception/admin and pharmacy paths now
call `supabase.realtime.setAuth()` immediately before `channel.subscribe()`.
This also polls as a fallback (same `useContractQuery` polling the pharmacy
path already relied on), so a missed Realtime event doesn't leave the UI
stale indefinitely — but live delivery over Realtime itself has not been
verified against a real Supabase project; only the subscription code's
structure is covered by `src/lib/data/supabase/__tests__/realtime.test.ts`.

### 2b. Enabling pg_cron / pg_net / vault

`0015_whatsapp_reminders_cron.sql` checks `pg_available_extensions` and skips
extension creation when an extension genuinely isn't installable (this is
what happens on local PGlite). On a real Supabase project these extensions
are available but may need enabling from **Database → Extensions** in the
dashboard first if the SQL editor refuses `create extension`.

### 2c. Deploy the WhatsApp reminders Edge Function — OPTIONAL while WhatsApp reminders are off

See **`docs/EDGE_FUNCTION_DEPLOY.md`** for the full instructions, covering
BOTH the Supabase CLI (`--no-verify-jwt`) and the Supabase Dashboard's own
Edge Functions editor, plus the exact list of secrets each method needs to
set. Skip this step entirely until the clinic is ready to actually send
WhatsApp reminders — nothing else in this schema depends on it.

### 2d. Store the function URL and CRON_SECRET in Vault

Run once, with real values (these calls are not logged to `cron.job`, only
the secret *name* is referenced from there):

```sql
select vault.create_secret(
  'https://<PROJECT_REF>.supabase.co/functions/v1/send-whatsapp-reminders',
  'whatsapp_reminders_function_url'
);
select vault.create_secret(
  '<CRON_SECRET_VALUE>',
  'whatsapp_reminders_cron_secret'
);
```

Verify: `select name from vault.decrypted_secrets;`

### 2e. Activate the cron job

Immediately before first activation, clean up any stale pending reminder
(more than 2 hours overdue, e.g. because reminders sat disabled for a while):

```sql
select expire_stale_whatsapp_reminders();
```

Then — only after the function is deployed AND both vault secrets exist AND
the cleanup above has run — uncomment and run the `cron.schedule(...)` block
at the bottom of `0015_whatsapp_reminders_cron.sql`'s header comment.

Check it's running: `select * from cron.job;`
Check recent runs: `select * from cron.job_run_details order by start_time desc limit 20;`
Stop it: `select cron.unschedule('send-whatsapp-reminders');`

### 2f. Reload PostgREST's schema cache

After applying new/changed RPCs (every migration from 0014 on adds or
replaces at least one function), PostgREST's schema cache can be stale until
reloaded:

```sql
NOTIFY pgrst, 'reload schema';
```

Then, in the SQL editor, confirm the RPCs most recently added/changed by this
addenda chain actually exist with their expected argument lists — one query
proves all of them at once:

```sql
select proname, pg_get_function_arguments(oid)
from pg_proc
where proname in (
  'create_walkin_bill', 'dispense_visit', 'finalize_charges', 'update_settings',
  'get_balance', 'receive_pending_payment', 'write_off_pending', 'void_walkin_bill',
  'get_patient_history', 'mark_patient_history_viewed', 'doctor_visit_stats', 'stats_period_bounds'
)
order by proname;
```

Expect exactly 12 rows (argument counts: `finalize_charges` 2, `dispense_visit`
5, `create_walkin_bill` 6, `update_settings` 9, `doctor_visit_stats` 3):
- `create_walkin_bill` — `p_customer_name text, p_customer_phone text, p_discount_percent numeric, p_idempotency_key uuid, p_lines jsonb, p_amount_received numeric DEFAULT NULL::numeric`
- `dispense_visit` — `p_visit_id uuid, p_lines jsonb, p_added_lines jsonb DEFAULT '[]'::jsonb, p_discount_percent numeric DEFAULT 0, p_amount_received numeric DEFAULT NULL::numeric`
- `doctor_visit_stats` — `p_period text, p_doctor_id uuid DEFAULT NULL::uuid, p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone` (Addendum 20, item 3 — gained `p_as_of`)
- `finalize_charges` — `p_visit_id uuid, p_amount_received numeric DEFAULT NULL::numeric` (unchanged signature; re-finalize logic fixed internally by Addendum 20, item 2)
- `get_balance` — `p_patient_id uuid DEFAULT NULL::uuid, p_customer_phone text DEFAULT NULL::text`
- `get_patient_history` — `p_patient_id uuid, p_limit integer DEFAULT 20, p_before timestamp with time zone DEFAULT NULL::timestamp with time zone` (unchanged signature; `p_limit` clamped internally by Addendum 20, item 4b)
- `mark_patient_history_viewed` — `p_patient_id uuid`
- `receive_pending_payment` — `p_scope text, p_amount numeric, p_idempotency_key uuid, p_patient_id uuid DEFAULT NULL::uuid, p_customer_phone text DEFAULT NULL::text, p_note text DEFAULT NULL::text`
- `stats_period_bounds` — `p_period text, p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone` (new in Addendum 20, item 3)
- `write_off_pending` — `p_scope text, p_amount numeric, p_reason text, p_patient_id uuid DEFAULT NULL::uuid, p_customer_phone text DEFAULT NULL::text`
- `void_walkin_bill` — `p_bill_id uuid, p_reason text` (signature unchanged by 0024 — re-created only to add the auto-write-off behavior)
- `update_settings` — `p_clinic_name text, p_clinic_address text, p_clinic_phone text, p_default_consultation_fee numeric, p_receipt_footer text, p_whatsapp_reminders_enabled boolean DEFAULT NULL::boolean, p_max_discount_percent numeric DEFAULT NULL::numeric, p_walkin_bill_default_print_format text DEFAULT NULL::text, p_print_letterhead_on_a4 boolean DEFAULT NULL::boolean`

### 2g. Confirm `create_walkin_bill`, `dispense_visit`, and `update_settings` are all visible to the pharmacy role / in the API schema cache

After reloading the schema cache, confirm the RPC is actually callable by a
pharmacy-role session (not just present in `pg_proc`) with a real API call —
e.g. from a pharmacy user's browser session or via `curl` with a pharmacy
user's access token:

```
curl -X POST 'https://<PROJECT_REF>.supabase.co/rest/v1/rpc/create_walkin_bill' \
  -H "apikey: <ANON_KEY>" \
  -H "Authorization: Bearer <PHARMACY_USER_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"p_customer_name":"Schema Cache Test","p_customer_phone":null,"p_lines":[],"p_discount_percent":0,"p_idempotency_key":"<any-unique-uuid>"}'
```

A `404`/`PGRST202` ("function not found in schema cache") here means the
`NOTIFY pgrst, 'reload schema'` step above either didn't run or hasn't
propagated yet — retry after a few seconds. An empty-lines validation error
response (not a 404) means the function is visible and this check passed —
the specific error is expected since `p_lines` is empty.

## 3. Hand-run smoke test checklist

After all 22 migrations and the manual steps above are done, work through
this checklist against the dev/staging project with real browser sessions
(one tab per role is easiest):

- [ ] Admin can sign in and see the admin dashboard.
- [ ] Reception can register a new patient and start a visit.
- [ ] Doctor can see the visit in their queue, add symptoms/diagnosis/medicines/tests, and prescribe.
- [ ] Reception can finalize charges and print the A4 reception receipt — confirm the letterhead header/footer renders (or doesn't, matching the `printLetterheadOnA4` setting).
- [ ] Pharmacy can see the dispensed visit, dispense medicines, and print the prescription (thermal and/or A4 — confirm the printed prescription's letterhead matches the real stationery).
- [ ] Pharmacy can create a walk-in bill (stock + service + test lines, including a test with no master price — confirm it's rejected until a price is entered) and print it (both thermal and A4 formats).
- [ ] Pharmacy can void a walk-in bill and confirm it still lists as VOIDED, excluded from the active walk-in total.
- [ ] Admin's sales report shows visit revenue and walk-in revenue as separate figures.
- [ ] Admin can toggle "Print letterhead on A4" off and confirm all three A4 print pages drop the header/footer (and that thermal prints are unaffected either way).
- [ ] (If WhatsApp reminders are enabled) a dispensed visit's reminder actually arrives around the 1h and 24h marks — confirmed via the `whatsapp_reminders` table's `sent_at`/`status`, not just that the cron job ran.

Do not consider migrations "applied cleanly" until every box above is
checked — a migration can apply without error and still leave an RPC the
PostgREST schema cache hasn't picked up, or an Edge Function the dashboard
UI shows as "deployed" but that 401s on every real call because a secret
wasn't actually set.
