-- Addendum 17, Part A1-A4: pending/partial-payment ledger.
--
-- NOT SAFE TO RE-RUN AS-IS past the CREATE TABLE/TYPE statements if this file
-- has already succeeded once (CREATE TABLE has no IF NOT EXISTS guard here
-- because PGlite/Postgres 15 `create table if not exists` would silently skip
-- re-applying column changes if the shape ever needs to change later — this
-- project's convention, same as every other brand-new-table migration in this
-- series, is "this file runs exactly once"). Function/grant/policy statements
-- below ARE idempotent (CREATE OR REPLACE / DROP IF EXISTS), so if this file
-- fails partway through a first run, fixing the cause and re-running it from
-- the top is safe EXCEPT for the `create table` statement itself, which will
-- error "already exists" on a second attempt — if that happens, inspect
-- whether the table was actually created before the failure and skip past it
-- manually rather than re-pasting the whole file blind.
--
-- receivable_entries is an append-only ledger, same RLS shape as audit_log
-- (migration 0002/0011/0004): SELECT is the only base-table RLS policy that
-- will ever exist on it, and even that is narrow (see below) — every WRITE
-- happens only through the SECURITY DEFINER RPCs in 0024, never directly.
--
-- Balance of an identity+scope = sum(due) - sum(payment) - sum(writeoff).
-- Never mutates bills or any existing ledger (stock_movements, audit_log).

create table receivable_entries (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('charges', 'medicine', 'walkin')),
  patient_id uuid references patients(id),
  customer_phone text,
  customer_name text,
  visit_id uuid references visits(id),
  bill_id uuid references bills(id),
  entry_type text not null check (entry_type in ('due', 'payment', 'writeoff')),
  -- Addendum 20, item 1: allow up to 2 decimal places (paise), not whole
  -- rupees only. Money math elsewhere in this schema (round(x, 2) on
  -- discounted totals, pack-price division) genuinely produces non-whole
  -- totals, and the default "received = full total" path must be able to
  -- record them without a spurious rejection.
  amount numeric not null check (amount > 0 and amount = round(amount, 2)),
  note text,
  idempotency_key uuid unique,
  created_by uuid not null references profiles(id),
  created_at timestamptz not null default now(),
  -- Identity shape per scope: charges/medicine are patient-identified (no
  -- walk-in customer fields); walkin is phone+name-identified (no patient).
  constraint receivable_entries_identity_shape check (
    (scope in ('charges', 'medicine') and patient_id is not null and customer_phone is null and customer_name is null)
    or
    (scope = 'walkin' and patient_id is null and customer_phone is not null and customer_name is not null)
  )
);

create index idx_receivable_entries_patient_scope on receivable_entries(patient_id, scope);
create index idx_receivable_entries_phone_scope on receivable_entries(customer_phone, scope);

alter table receivable_entries enable row level security;

-- No INSERT/UPDATE/DELETE policy for any role, ever — writes happen only
-- through get_balance's callers (SECURITY DEFINER RPCs in 0024), which run
-- as the function owner (postgres) and bypass RLS internally, same as
-- write_audit_log already does for audit_log.
--
-- No base-table SELECT policy either, deliberately: Part A3 requires
-- per-scope visibility that varies by role AND by which identity column
-- matches (reception sees charges+medicine for ANY patient, pharmacy sees
-- medicine by patient and walkin by phone, never seeing patient_id for
-- walkin rows since that column doesn't apply there) — expressing that
-- correctly as a single row-level USING clause would require re-deriving
-- the same role logic the RPCs already encode, in two places that could
-- drift apart. Per the addendum's own A3 instruction ("prefer all reads go
-- through get_balance if that satisfies every UI need"), there is no direct
-- table grant to authenticated at all; get_balance (0024) is the only read
-- path, and it is a SECURITY DEFINER function that filters by the CALLING
-- role before returning anything.
revoke all on receivable_entries from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Verification: expect one row, table_name = 'receivable_entries', with the
-- identity-shape CHECK constraint present.
-- ---------------------------------------------------------------------------
select t.table_name, c.constraint_name
from information_schema.tables t
join information_schema.table_constraints c
  on c.table_name = t.table_name and c.constraint_type = 'CHECK' and c.constraint_name = 'receivable_entries_identity_shape'
where t.table_name = 'receivable_entries';
