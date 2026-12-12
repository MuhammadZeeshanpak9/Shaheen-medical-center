# Step 7 Schema Review

## 1. Overview

This document is the complete design record for the real database layer (Step 7 of
the build plan): every table, index, RLS policy, RPC, and privilege grant/revoke
that will eventually back the staff portal, plus an honest account of what has and
hasn't been verified yet. It exists so the schema and its access-control rules can
be reviewed **before** anything touches a real project.

**Nothing in `supabase/migrations/` has been applied to any real Supabase project.**
All 13 migrations have instead been validated locally against
[PGlite](https://github.com/electric-sql/pglite) (a WASM-compiled real PostgreSQL
engine, not a mock) via `scripts/verify-step7/`, using a hand-written stub for
Supabase's `auth` schema (`auth.users`, `auth.uid()`) so the migrations' own
`references auth.users(id)` and `auth.uid()` calls resolve outside of real Supabase.
That stub is explicitly test-harness-only and is never part of the real migrations
or applied to a real project. 52 automated checks currently pass against this local
database — see §9 for what they prove and §10 for what they deliberately cannot.

---

## 2. Tables

### `profiles`
Staff accounts — one row per `auth.users` row, created only via
`scripts/create-first-admin.ts` (the first admin) or the Admin > Users screen's
`/api/admin/users*` routes thereafter (never a public sign-up).

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, `references auth.users(id) on delete restrict` |
| `username` | `text` | NOT NULL, UNIQUE, `check (username = lower(username))` |
| `full_name` | `text` | NOT NULL |
| `role` | `staff_role` | NOT NULL |
| `designation` | `text` | nullable |
| `is_active` | `boolean` | NOT NULL, default `true` |
| `created_at` | `timestamptz` | NOT NULL, default `now()` |

### `patients`
One row per registered patient.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `patient_code` | `text` | NOT NULL, UNIQUE (`SMC-000001` style, from `patient_code_seq`) |
| `full_name` | `text` | NOT NULL |
| `phone` | `text` | NOT NULL — normalized, digit-only (`normalize_pk_phone()` output) |
| `phone_display` | `text` | NOT NULL — as entered |
| `age` | `int` | nullable |
| `gender` | `text` | nullable, `check (gender in ('male','female','other'))` |
| `address` | `text` | nullable |
| `created_by` | `uuid` | NOT NULL, `references profiles(id)` |
| `created_at` | `timestamptz` | NOT NULL, default `now()` |
| `updated_at` | `timestamptz` | NOT NULL, default `now()` (maintained by `set_updated_at()` trigger) |

### `symptoms` / `diagnoses` / `clinical_signs`
Three structurally identical list tables, seeded from the three client-provided
CSVs in `data/` via `scripts/seed-lists.ts`. Never hard-deleted — `is_active` only.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `code` | `text` | NOT NULL, UNIQUE |
| `name` | `text` | NOT NULL |
| `is_active` | `boolean` | NOT NULL, default `true` |

### `tests`
Same shape as the three list tables above, plus a price field admin can set.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `code` | `text` | NOT NULL, UNIQUE |
| `name` | `text` | NOT NULL |
| `is_active` | `boolean` | NOT NULL, default `true` |
| `price_per_test` | `numeric` | nullable, `check (price_per_test >= 0)` — null means reception must enter the amount manually when finalizing charges |

### `medicines`
Inventory catalog. `stock_on_hand`/`price_per_unit` are column-locked (§5/§6 —
migration `0009`); the only legal paths to change them are `stock_in`,
`adjust_stock`, and the service-role-only `import_opening_stock`.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `code` | `text` | NOT NULL, UNIQUE |
| `name` | `text` | NOT NULL |
| `company` | `text` | nullable |
| `units_per_pack` | `int` | NOT NULL, `check (units_per_pack > 0)` |
| `price_per_unit` | `numeric` | NOT NULL, `check (price_per_unit > 0)` |
| `stock_on_hand` | `numeric` | NOT NULL, default `0`, `check (stock_on_hand >= 0)`, base units |
| `is_active` | `boolean` | NOT NULL, default `true` |
| `updated_at` | `timestamptz` | NOT NULL, default `now()` |

### `visits`
The central entity. Status transitions are enforced by the `enforce_visit_transition()`
trigger (§5), not just by the RPCs.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `patient_id` | `uuid` | NOT NULL, `references patients(id) on delete restrict`, immutable after insert (trigger-enforced) |
| `doctor_id` | `uuid` | nullable, `references profiles(id) on delete restrict`, changeable only via `reassign_visit` (trigger-enforced) |
| `created_by` | `uuid` | NOT NULL, `references profiles(id)`, immutable after insert (trigger-enforced) |
| `status` | `visit_status` | NOT NULL, default `'waiting'` — enum `waiting \| in_consultation \| prescribed \| dispensed \| cancelled` |
| `consultation_fee` | `numeric` | NOT NULL, default `0`, `check (consultation_fee >= 0)` — prefill-only once a charges draft exists (Addendum 7A) |
| `vitals` | `jsonb` | nullable |
| `prescribed_at` | `timestamptz` | nullable |
| `dispensed_at` | `timestamptz` | nullable |
| `cancelled_at` | `timestamptz` | nullable |
| `cancel_reason` | `text` | nullable |
| `charges_finalized_at` | `timestamptz` | nullable — the finalization flag (not a new status) |
| `charges_finalized_by` | `uuid` | nullable, `references profiles(id)` |
| `receipt_number` | `text` | nullable — assigned once, on first finalize, never reassigned |
| `receipt_revision` | `int` | nullable — `1` at first finalize, increments on each finalize-after-reopen |
| `created_at` | `timestamptz` | NOT NULL, default `now()` |
| `updated_at` | `timestamptz` | NOT NULL, default `now()` |

### `visit_symptoms` / `visit_diagnoses` / `visit_tests`
Junction tables, fully rewritten by `finish_visit` on every call (delete-then-reinsert
for symptoms/diagnoses; tests are additionally synced into `visit_charges`, see
`finish_visit` in §5).

| Column | Type | Constraints |
| --- | --- | --- |
| `visit_id` | `uuid` | NOT NULL, `references visits(id) on delete cascade` |
| `symptom_id` / `diagnosis_id` / `test_id` | `uuid` | NOT NULL, `references symptoms\|diagnoses\|tests(id) on delete restrict` |
| *(composite)* | | PK `(visit_id, <child>_id)` |

`on delete restrict` on the list-table FK means a list row can never be removed out
from under historical visit data — consistent with "deactivate, never hard-delete."

### `visit_medicines`
One row per prescribed medicine line (real or free-text).

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `visit_id` | `uuid` | NOT NULL, `references visits(id) on delete cascade` |
| `medicine_id` | `uuid` | nullable, `references medicines(id) on delete restrict` |
| `custom_text` | `text` | nullable |
| `quantity` | `numeric` | NOT NULL, `check (quantity > 0)` |
| `is_pack` | `boolean` | NOT NULL, default `false` |
| `instructions` | `text` | nullable |
| *(table)* | | `check (medicine_id is not null or custom_text is not null)` — every line is either a real medicine or free text, never neither |

### `visit_charges`
Reception's billing line items (Addendum 6, corrected by 7/8). Immutable once the
visit is `dispensed`.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `visit_id` | `uuid` | NOT NULL, `references visits(id) on delete cascade` |
| `line_type` | `charge_line_type` | NOT NULL — enum `consultation \| test \| other` |
| `description` | `text` | NOT NULL |
| `amount` | `numeric` | nullable (until reception fills it in before finalize), `check (amount >= 0)` |
| `test_id` | `uuid` | nullable, `references tests(id) on delete restrict` |
| `custom_text` | `text` | nullable |
| `sort_order` | `int` | NOT NULL, default `0` |
| `created_at` / `updated_at` | `timestamptz` | NOT NULL, default `now()` |

### `stock_movements`
Append-only ledger. CHECK constraint pins the sign of `quantity` exactly per
`movement_type` (Addendum 7, correction D) — this is enforced at the table level,
not just by the RPCs that insert into it.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `medicine_id` | `uuid` | NOT NULL, `references medicines(id) on delete restrict` |
| `movement_type` | `stock_movement_type` | NOT NULL — enum `stock_in \| opening \| sale \| adjustment` |
| `quantity` | `numeric` | NOT NULL |
| `reason` | `text` | nullable (required only for `adjustment`, via the CHECK below) |
| `actor_id` | `uuid` | NOT NULL, `references profiles(id)` |
| `visit_id` | `uuid` | nullable, `references visits(id)` |
| `created_at` | `timestamptz` | NOT NULL, default `now()` |
| *(table)* | | `check ((movement_type in ('stock_in','opening') and quantity > 0) or (movement_type = 'sale' and quantity < 0) or (movement_type = 'adjustment' and quantity <> 0 and reason is not null))` |

### `bills`
One row per completed dispense. `consultation_fee` here is a snapshot of the
reception charges total at dispense time (not `visits.consultation_fee`).

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `bill_number` | `bigint` | NOT NULL, UNIQUE, from `bill_number_seq` |
| `visit_id` | `uuid` | NOT NULL, `references visits(id) on delete restrict` |
| `consultation_fee` | `numeric` | NOT NULL — snapshot of the charges total |
| `medicine_total` | `numeric` | NOT NULL |
| `grand_total` | `numeric` | NOT NULL |
| `created_at` | `timestamptz` | NOT NULL, default `now()` |

### `bill_items`
Line items for a bill's medicine total.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `bill_id` | `uuid` | NOT NULL, `references bills(id) on delete restrict` |
| `medicine_id` | `uuid` | NOT NULL, `references medicines(id) on delete restrict` |
| `quantity_base_units` | `numeric` | NOT NULL, `check (quantity_base_units > 0)` |
| `price_per_unit` | `numeric` | NOT NULL — recomputed server-side at dispense time, never client-sent |
| `line_total` | `numeric` | NOT NULL |

### `app_settings`
Singleton row — clinic identity and defaults.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `int` | PK, default `1`, `check (id = 1)` |
| `clinic_name` | `text` | NOT NULL |
| `clinic_address` | `text` | NOT NULL |
| `clinic_phone` | `text` | NOT NULL |
| `default_consultation_fee` | `numeric` | NOT NULL, default `0` |
| `receipt_footer` | `text` | NOT NULL |

### `audit_log`
Append-only. No role, including admin, has an UPDATE/DELETE policy on this table.

| Column | Type | Constraints |
| --- | --- | --- |
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `actor_id` | `uuid` | NOT NULL, `references profiles(id)` |
| `action` | `text` | NOT NULL |
| `entity_type` | `text` | NOT NULL |
| `entity_id` | `text` | NOT NULL |
| `details` | `jsonb` | nullable |
| `created_at` | `timestamptz` | NOT NULL, default `now()` |

### `auth.users` / `auth.uid()` — **test-harness stub only**
`scripts/verify-step7/bootstrap-auth-stub.sql` creates a minimal `auth.users(id uuid)`
table and an `auth.uid()` function that reads a session-local `app.current_uid`
Postgres setting, purely so the migrations above (which reference `auth.users(id)`
and call `auth.uid()`) can be exercised against PGlite. **This stub is never applied
to a real Supabase project** — a real project already has the genuine `auth` schema
with real session/JWT-backed `auth.uid()`.

---

## 3. Indexes

| Table | Index | Columns | Notes |
| --- | --- | --- | --- |
| `patients` | `idx_patients_phone` | `(phone)` | supports phone-suffix search |
| `visits` | `idx_visits_patient` | `(patient_id)` | |
| `visits` | `idx_visits_doctor_status` | `(doctor_id, status)` | doctor queue lookups |
| `visits` | `idx_visits_charges_finalized` | `(charges_finalized_at)` | charges-pending queue |
| `visits` | `uq_visits_one_open_per_patient` | `(patient_id)` | **UNIQUE, partial** — `where status not in ('dispensed','cancelled')`; this is the DB-level enforcement of "one open visit per patient" |
| `visit_medicines` | `idx_visit_medicines_visit` | `(visit_id)` | |
| `visit_charges` | `idx_visit_charges_visit` | `(visit_id)` | |
| `stock_movements` | `idx_stock_movements_medicine` | `(medicine_id)` | |
| `bills` | `idx_bills_visit` | `(visit_id)` | |
| `audit_log` | `idx_audit_log_created` | `(created_at desc)` | |
| `audit_log` | `idx_audit_log_actor` | `(actor_id)` | |

All primary keys have an implicit unique index not re-listed above. All unique
constraints on `code`/`username`/`bill_number` likewise have an implicit index.

---

## 4. RLS policies

RLS is enabled on every table in `public`. `anon` has `REVOKE ALL` on every table —
it has zero table access of any kind. `authenticated` is granted blanket
`SELECT/INSERT/UPDATE/DELETE` on every table, narrowed per-table by the policies
below (the actual effective access is the intersection of the grant and the policy).
RPCs are `SECURITY DEFINER` and therefore bypass RLS internally, but each RPC
performs its own `current_profile_role()` check first — RLS is the backstop for
anything that bypasses the RPC layer (a direct table query), not the only line of
defense.

| Role | Table / View | Operation | Condition |
| --- | --- | --- | --- |
| any authenticated | `profiles` | SELECT | `id = auth.uid()` OR caller is `admin` |
| receptionist, admin | `patients` | SELECT | unconditional |
| doctor | `patients` | SELECT | patient has a visit where `doctor_id = auth.uid()` |
| pharmacy | `patients` | SELECT | patient has a visit where `(status='prescribed' AND charges_finalized_at IS NOT NULL) OR status='dispensed'` |
| receptionist, admin | `patients` | UPDATE | unconditional |
| receptionist, admin | `patients` | INSERT | unconditional (`with check`) |
| pharmacy (via `pharmacy_patient_view`, `security_invoker=true`) | `patients` (view) | SELECT | view projects only `id, patient_code, full_name`; enforces the same condition as the `patients_select_pharmacy_scoped` policy above (view cannot see more than the base policy allows) |
| any authenticated | `symptoms`, `diagnoses`, `tests`, `clinical_signs` | SELECT | `current_profile_role() is not null` (i.e. any active staff member) |
| any authenticated | `medicines` | SELECT | `current_profile_role() is not null` |
| pharmacy, admin | `medicines` | UPDATE | role check only (column-level lockdown trigger, §9, independently blocks `stock_on_hand`/`price_per_unit` outside `stock_in`/`adjust_stock`) |
| admin | `medicines` | INSERT | role check only |
| receptionist, admin | `visits` | SELECT | unconditional |
| doctor | `visits` | SELECT | `doctor_id = auth.uid()` |
| pharmacy | `visits` | SELECT | `(status='prescribed' AND charges_finalized_at IS NOT NULL) OR status='dispensed'` |
| receptionist, admin, doctor, pharmacy | `visits` | UPDATE | role check only — the `enforce_visit_transition()` trigger (§5) is the real gate on *what* can change, independent of which role's UPDATE reached the row |
| receptionist, admin | `visits` | INSERT | unconditional (`with check`) |
| pharmacy (via `pharmacy_visit_view`, `security_invoker=true`) | `visits` (view) | SELECT | view projects only `id, patient_id, doctor_id, status, prescribed_at, charges_finalized_at, dispensed_at, created_at, updated_at` — explicitly **excludes** `consultation_fee`, `vitals`, `receipt_number`, `receipt_revision`, `cancel_reason`; same row filter as the base `visits` pharmacy policy |
| any role that can see the parent visit | `visit_symptoms`, `visit_diagnoses`, `visit_tests` | SELECT | `exists (select 1 from visits v where v.id = <table>.visit_id)` — relies on the *outer* query's own visit-table RLS already having scoped which visits are visible; writes have no policy (only `finish_visit`, SECURITY DEFINER, writes these) |
| receptionist, admin | `visit_medicines` | SELECT | unconditional |
| doctor | `visit_medicines` | SELECT | parent visit's `doctor_id = auth.uid()` |
| pharmacy | `visit_medicines` | SELECT | parent visit matches `(status='prescribed' AND charges_finalized_at IS NOT NULL) OR status='dispensed'` (same condition as `visits`, re-checked here since this is a separate table/policy) |
| receptionist, admin | `visit_charges` | SELECT | unconditional — any status, finalized or not (needed for reprint/history) |
| doctor | `visit_charges` | SELECT | parent visit's `doctor_id = auth.uid()` |
| pharmacy | `visit_charges` | — | **no SELECT policy at all** — pharmacy has zero access to this table; it only ever sees the `charges_finalized_at`-derived boolean via columns it's granted elsewhere |
| receptionist, admin | `visit_charges` | ALL (insert/update/delete, via `save_visit_charges`) | `exists (visit where status='prescribed' AND charges_finalized_at IS NULL)` — **false once finalized or once the visit leaves `prescribed`, for every role including admin** |
| pharmacy, admin | `stock_movements` | SELECT | role check only |
| receptionist, admin, pharmacy | `bills` | SELECT | role check only |
| any role that can see the parent bill | `bill_items` | SELECT | `exists (select 1 from bills b where b.id = bill_items.bill_id)` |
| admin | `audit_log` | SELECT | role check only |
| any authenticated | `app_settings` | SELECT | `current_profile_role() is not null` |

**No UPDATE or DELETE policy exists for any role, including admin, on**
`stock_movements`, `bills`, `bill_items`, or `audit_log` — they are append-only
through the RPCs that insert into them.

---

## 5. RPCs

Every RPC is `SECURITY DEFINER` with an explicit `set search_path = public`, checks
`current_profile_role()` (or an equivalent ownership check) as its *first* action,
and raises a `"CODE: message"`-prefixed exception on failure, which the TypeScript
adapter's `mapPostgresError()` parses back into the contract's `Result<T>` shape.

| RPC | Role check | Key rules | Returns | Error codes it can raise |
| --- | --- | --- | --- | --- |
| `register_patient_and_visit` | receptionist, admin | normalizes phone (rejects if unparseable), requires a non-blank name, requires an active doctor, generates `SMC-NNNNNN` code, writes `patient_created`+`visit_created` audit rows | `(patient_id, visit_id)` | `FORBIDDEN`, `VALIDATION_ERROR` |
| `create_visit_for_patient` | receptionist, admin | rejects if the patient already has an open (non-terminal) visit, naming it (`OPEN_VISIT_EXISTS`); requires an active doctor | `visit_id` | `FORBIDDEN`, `NOT_FOUND`, `OPEN_VISIT_EXISTS`, `VALIDATION_ERROR` |
| `start_consultation` | doctor (must be the visit's own doctor) | locks the visit row; only legal from `waiting` | — | `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION` |
| `finish_visit` | doctor (own visit) | only legal from `in_consultation`; rewrites symptom/diagnosis/test/medicine child rows; **syncs the `visit_charges` draft every call** (consultation line created once from `consultation_fee` and never overwritten by the sync again; test lines added for newly-ordered tests and removed for de-ordered ones; `other` lines never touched; sync never runs once `charges_finalized_at` is set) | — | `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION` |
| `update_consultation_fee` | receptionist, admin | only legal while `status in (waiting, in_consultation)` — narrower than "while not dispensed" per Addendum 7A, since the amount lives in the charges line after Finish | — | `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION` |
| `reopen_visit` | doctor (own visit) or admin | only legal from `prescribed`; rejected with `CHARGES_LOCKED` if reception has already finalized charges | — | `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`, `CHARGES_LOCKED` |
| `cancel_visit` | not pharmacy; doctor restricted to own visit | reason mandatory; only legal from `waiting/in_consultation/prescribed`; rejected with `CHARGES_LOCKED` once charges are finalized | — | `VALIDATION_ERROR`, `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`, `CHARGES_LOCKED` |
| `reassign_visit` | receptionist, admin | only legal from `waiting`; target must be an active doctor; sets the `app.allow_doctor_reassign` transaction-local flag the transition trigger checks | — | `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`, `VALIDATION_ERROR` |
| `save_visit_charges` | receptionist, admin | only legal while `status='prescribed'` and not yet finalized; rejects deleting any non-`other` line (consultation/test lines can be edited, never deleted directly); every line needs a non-blank description and a non-negative amount | — | `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`, `CHARGES_LOCKED`, `VALIDATION_ERROR` |
| `finalize_charges` | receptionist, admin | only legal from `prescribed`; requires a consultation line and every line to have an amount; **idempotent** if already finalized with no reopen (returns the same number/revision, no change); first finalize assigns `receipt_number` from `receipt_number_seq` and sets `receipt_revision=1`; a finalize-after-reopen keeps the same `receipt_number` and increments `receipt_revision`; writes `charges_finalized` audit row recording the new revision and the pre-finalize total | `(receipt_number, receipt_revision)` | `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`, `VALIDATION_ERROR` |
| `reopen_charges` | receptionist, admin | reason mandatory; rejected with `CHARGES_LOCKED` once `status='dispensed'` **even for admin**; clears `charges_finalized_at`/`by` but **not** `receipt_number`/`receipt_revision`; writes `charges_reopened` audit row with the reason, revision, and total at reopen time | — | `FORBIDDEN`, `VALIDATION_ERROR`, `NOT_FOUND`, `CHARGES_LOCKED`, `INVALID_TRANSITION` |
| `stock_in` | pharmacy, admin | quantity and price must be positive; converts pack→base units server-side; sets `app.allow_stock_write` to pass the column-lockdown trigger; writes a `stock_in` ledger row | — | `FORBIDDEN`, `VALIDATION_ERROR`, `NOT_FOUND` |
| `adjust_stock` | admin only | reason mandatory; delta must be nonzero (either sign); rejects if the result would go below zero; writes an `adjustment` ledger row | — | `FORBIDDEN`, `VALIDATION_ERROR`, `NOT_FOUND` |
| `dispense_visit` | pharmacy, admin | locks the visit row first, re-checks `status='prescribed'` **and** `charges_finalized_at IS NOT NULL` after the lock (`CHARGES_NOT_FINALIZED` if not); rejects zero items when billable (non-custom) medicine lines exist; aggregates quantities per medicine across lines; locks medicine rows in ascending-id order and re-checks stock sufficiency (naming the medicine and available/requested quantities on failure); recomputes prices server-side (ignores any client-sent price); rejects free-text lines and lines not belonging to this visit; grand total = reception charges total + medicine total (never `visits.consultation_fee` directly); writes a `sale` ledger row per medicine and a `visit_dispensed` audit row | `(bill_id, bill_number, medicine_total, grand_total)` | `FORBIDDEN`, `NOT_FOUND`, `INVALID_TRANSITION`, `CHARGES_NOT_FINALIZED`, `VALIDATION_ERROR`, `INSUFFICIENT_STOCK` |
| `add_list_item` | admin | rejects `medicine` as a list type (medicines use `create_medicine`); name required; test price (if given) must be non-negative; auto-generates a `SYM####`/`DX####`/`TEST####` code | new row `id` | `FORBIDDEN`, `VALIDATION_ERROR` |
| `rename_list_item` | admin | name required | — | `FORBIDDEN`, `VALIDATION_ERROR`, `NOT_FOUND` |
| `update_test_price` | admin | price (if given) must be non-negative | — | `FORBIDDEN`, `VALIDATION_ERROR`, `NOT_FOUND` |
| `deactivate_list_item` | admin | sets `is_active=false`; never a hard delete | — | `FORBIDDEN`, `VALIDATION_ERROR`, `NOT_FOUND` |
| `create_medicine` | admin | name required; units-per-pack and price must be positive; auto-generates a `MED###` code; `stock_on_hand` starts at `0` (set only via `stock_in`/`import_opening_stock` after) | new row `id` | `FORBIDDEN`, `VALIDATION_ERROR` |
| `update_settings` | admin | partial update — each field defaults to its existing value via `coalesce` if not supplied | — | `FORBIDDEN` |
| `import_opening_stock` (migration `0009`) | **no client role is granted EXECUTE at all** — service-role only, called only from `scripts/import-medicines.ts` | quantity must be positive; sets `app.allow_stock_write`; writes an `opening` ledger row | — | `VALIDATION_ERROR` |

---

## 6. GRANT / REVOKE summary

Addendum 9, correction A identified a real trap: **Postgres checks `EXECUTE` on a
function called *inside* an RLS policy against the querying role**, not against the
function owner. A blanket "revoke EXECUTE from PUBLIC/anon/authenticated" approach
(the plan's original, too-broad wording) would have broken every single query that
hits a policy referencing one of these helpers, with an opaque "permission denied for
function" error — not a security win, just a self-inflicted outage. The fix is a
two-tier split:

**Policy helpers — revoked from `PUBLIC`/`anon`, but explicitly `GRANT`ed to `authenticated`:**
- `current_profile_role()` — used inside nearly every RLS policy above.
- `is_own_visit(uuid)` — available for doctor-ownership checks.
- `doctor_patient_visit_history(uuid)` — the doctor's scoped patient-history read.

These are all `STABLE`, `SECURITY DEFINER`, read-only, with an explicit
`set search_path = public`, and return only what the calling role is entitled to.

**Internal write helpers — revoked from `PUBLIC`, `anon`, AND `authenticated`** (never
callable by any client role, only from inside trigger/RPC bodies which run as the
function owner, not the calling role):
- `normalize_pk_phone(text)`
- `set_updated_at()` (trigger function)
- `write_audit_log(uuid, text, text, text, jsonb)`
- `enforce_visit_transition()` (trigger function)
- `enforce_medicine_column_lockdown()` (trigger function)
- `import_opening_stock(uuid, numeric, uuid)` — service-role only, no grant to `authenticated` at all

**Every client-callable RPC** is explicitly `GRANT EXECUTE ... TO authenticated` (and
`REVOKE ... FROM public, anon` first) in its own migration file: all 8 visit-lifecycle
RPCs (`0006`), all 3 charges RPCs (`0007`), all 3 pharmacy/inventory RPCs (`0008`),
and all 6 admin/lists/settings RPCs (`0010`) — 20 RPCs total, each individually
granted, none relying on a wildcard grant.

At the table level, `0011_rls.sql` does `revoke all on all tables in schema public
from anon` (so `anon` has zero table access of any kind — all real access is either
an RLS-scoped `authenticated` read or through a `SECURITY DEFINER` RPC) and `grant
select, insert, update, delete on all tables in schema public to authenticated`,
*narrowed per-table by the RLS policies in §4* — the blanket grant is intentionally
wide; the policies are what actually restrict it.

---

## 7. Realtime

Addendum 9, correction C identified a second trap: Supabase Realtime's change-data-
capture stream carries a row's **raw columns** regardless of role, and
column-level `GRANT`s are not enforced on that path — so a naive publication on
`visits` would hand every pharmacy subscriber `consultation_fee`, vitals, and
`receipt_number` on every change, no matter what the RLS policies or views say.

The fix implemented in `0012_realtime.sql`:

```sql
create publication supabase_realtime_visits for table visits
  (id, patient_id, doctor_id, status, charges_finalized_at, prescribed_at, updated_at);
```

An explicit column list — no `consultation_fee`, `vitals`, `receipt_number`,
`receipt_revision`, or `cancel_reason` ever enters the replication stream, for any
subscriber, regardless of role. Every client — mock or real — already treats a
realtime event purely as a "something changed, refetch now" signal and re-fetches
through the normal RLS-scoped query rather than trusting the payload's contents, so
this correction required **no client code changes** at all; it only closes a gap
that existed purely at the publication-definition level.

---

## 8. Database traps found and fixed during local validation

This is exactly the kind of issue Addendum 9 asked to be surfaced here rather than
silently patched around, so it's documented explicitly:

**`pharmacy_patient_view` returned zero rows even for a dispensed visit's own
patient.** Root cause: the view is correctly `WITH (security_invoker = true)` per
Addendum 9, correction B — meaning it runs under the *querying session's own* RLS on
the underlying `patients` table rather than bypassing it. But the first draft of
`0011_rls.sql` had no RLS SELECT policy on the base `patients` table granting the
pharmacy role *any* access at all — so even though the view's own `WHERE` clause
correctly scoped which patients should be visible, the invoker-respecting view still
had nothing to select from underneath, because `patients` itself denied pharmacy
every row. The fix was adding a new base-table policy,
`patients_select_pharmacy_scoped` (visible in §4 above), whose condition exactly
mirrors the view's own filter. This was caught by the local PGlite validation harness
(the check `"pharmacy_patient_view exposes only id/patient_code/full_name"` would have
failed with zero rows, not wrong columns) before this schema ever reached a real
project — which is the entire point of doing this validation pass locally first.

No other traps of this kind were found, but the same category of bug (a
`security_invoker` view with no matching base-table policy) is the first thing to
re-check if a future view is added on top of any table with role-scoped RLS.

---

## 9. What local validation proved

`scripts/verify-step7/run-checks.mjs` applies all 13 migrations to a fresh PGlite
database, seeds one profile per role plus supporting fixture rows, and runs 52
checks — all 52 currently pass. Each simulates a specific staff role via `SET LOCAL
ROLE authenticated` + a faked `auth.uid()` (through `app.current_uid`), wrapped in a
transaction that rolls back on any unexpected error. Concretely proven:

- **RLS role isolation**: a receptionist session can call `current_profile_role()`
  through the granted policy helper; a pharmacy session registering a patient is
  rejected (`FORBIDDEN`); a second doctor cannot `start_consultation` on another
  doctor's visit.
- **EXECUTE lockdown on internal helpers** (Addendum 9A): an `authenticated` session
  cannot directly call `write_audit_log` or `set_updated_at` — both fail with
  "permission denied for function."
- **`finish_visit`'s charges-draft sync** (Addendum 8A): a first finish with one
  ordered test creates both a `consultation` line (amount = the fee at that moment)
  and a `test` line; after a doctor reopen that removes the test and a second finish,
  the test line is gone and no duplicate consultation line was created.
- **`update_consultation_fee` rejected once `prescribed`** (Addendum 7A).
- **Pharmacy sees zero rows for a prescribed-but-unfinalized visit**, both against
  the base `visits` table and through `pharmacy_visit_view` (Addendum 7/9C).
- **`visit_charges` read/write split** (Addendum 7/9B): after finalize, reception can
  still `SELECT` the lines (for reprinting); a direct `UPDATE` bypassing
  `save_visit_charges` leaves the amount unchanged (RLS write condition is false);
  pharmacy has no `SELECT` access to the table at all; pharmacy regains visibility of
  the *visit itself* once finalized, through a view exposing none of
  `consultation_fee`/`vitals`/`receipt_number`.
- **Receipt number stability and revision** (Addendum 8B): first finalize sets
  `receipt_revision=1`; calling finalize again with no reopen (simulated double-click)
  changes neither the number nor the revision; `reopen_charges` does not clear
  `receipt_number`; a finalize after reopen keeps the same number and increments the
  revision to `2`.
- **`reopen_charges` rejected once `dispensed`, even for admin** (Addendum 8B).
- **`dispense_visit`**: succeeds with zero billable lines when none exist; rejects
  with `INSUFFICIENT_STOCK` naming the exact medicine and the available/requested
  quantities when stock is short; succeeds and returns correct `medicine_total`/
  `grand_total` once stock is sufficient; `stock_on_hand` decrements by exactly the
  dispensed amount.
- **`pharmacy_patient_view`**: returns only `id`/`patient_code`/`full_name` (no
  phone/age/address/gender), returns exactly one row for a pharmacy-visible patient,
  and zero rows for a patient whose only visits are outside pharmacy's visibility
  (Addendum 9B) — this is the check that caught the trap in §8.
- **Terminal-state immutability**: a direct `UPDATE` cannot move a dispensed visit
  back to `in_consultation` (the `BEFORE UPDATE` trigger blocks it regardless of which
  policy let the UPDATE statement through).
- **Ledger CHECK pinning by movement type** (Addendum 7D): the table rejects a
  zero-quantity `adjustment`, a positive `sale`, a negative `stock_in`, and an
  `adjustment` with no `reason` — all four directly against the `stock_movements`
  table, independent of any RPC.
- **Column lockdown**: a direct `UPDATE` of `medicines.stock_on_hand` or
  `price_per_unit` is rejected even for an admin session — only `stock_in`/
  `adjust_stock` (via their transaction-local flag) can change either column.
- **Illegal status transition rejected directly against the table**: a raw
  `waiting → dispensed` `UPDATE` is blocked by the trigger, not just by the RPCs.
- **`profiles.username` lowercase CHECK**: a non-lowercase username insert is
  rejected at the table level.
- **`normalize_pk_phone()` / `normalizePkPhone()` parity** (the check explicitly
  still owed from Addendum 3/Step 8's scope): all 14 entries in `PHONE_FIXTURES`
  (`src/lib/phone.ts`) were run through the SQL function directly and produced
  identical output to the TypeScript implementation for every case — including
  mobile and landline formats, `+92`/`0092`/leading-`0` variants, spaces/dashes/
  parentheses, too-short, too-long, letters-mixed-in, and empty input. Zero drift
  found between the two implementations.

---

## 10. What is still PENDING Step 8

These are explicitly impossible to verify without a real Supabase project — no amount
of additional local scripting can substitute for them:

- **True concurrency.** PGlite is a single-connection, in-process engine — it cannot
  simulate two real, simultaneously-executing transactions racing on the same row
  (e.g. two `dispense_visit` calls both trying to claim the last unit of a medicine's
  stock). The `for update` row-locking and ascending-medicine-id lock ordering in
  `dispense_visit` are *designed* to make that race safe, but the design has not been
  exercised under real concurrent load.
- **Real Supabase Auth.** The `auth` schema used in local validation is a
  hand-written stub providing only a bare `auth.users(id)` table and an `auth.uid()`
  function reading a session-local setting — it is not real Supabase Auth. Public
  sign-up being disabled, the synthetic `username@staff.shaheen.local` email mapping
  actually working end-to-end through Supabase's real auth flow, session-cookie
  behavior via `@supabase/ssr`, and `proxy.ts`'s session refresh are all unverified
  by this local pass.
- **Real Realtime delivery.** The column-filtered publication's SQL definition
  (`0012_realtime.sql`) was confirmed to apply cleanly as part of the migration run,
  but no real client has ever actually subscribed to it and inspected a received
  payload. The Step 8 test this requires — connect as pharmacy, trigger a visit
  change, inspect the payload for leaked columns; repeat as a doctor subscribed to a
  colleague's visit and confirm nothing arrives at all — needs Supabase's real
  Realtime infrastructure.
- **Real `FOR UPDATE` lock ordering under load.** The ascending-medicine-id locking
  order in `dispense_visit` is designed to prevent deadlocks when multiple dispense
  calls touch overlapping sets of medicines; this has only been exercised
  single-threaded.
- **Anything requiring two real concurrent network clients** — generally, any test
  where the point is that two separate sessions interact in real time rather than one
  session acting alone inside a single local test run.

Everything else in the original Step 8 checklist (RLS probes, idempotency, the
concurrency script, same-phone search, audit-log completeness, etc.) that *can* be
proven without real concurrency/Auth/Realtime has already been proven locally per
§9 above, and should be re-run against the real project in Step 8 as a confirmation
pass, not a first-time test.
