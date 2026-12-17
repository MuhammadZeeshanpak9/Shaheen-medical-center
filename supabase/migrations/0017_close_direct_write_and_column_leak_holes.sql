-- Addendum 12, section C: closes every remaining direct-table-write path and
-- column-leak path that depended on application code (the TS adapter) never
-- choosing to use them, rather than on the database itself refusing them.
--
-- Addendum 16, item 2: NOT SAFE TO RE-RUN, but with graceful handling on
-- most statements. `drop policy if exists`, `create or replace function`,
-- and `revoke`/`grant` are all idempotent. `create table`/`create view`
-- (without `or replace`) and the new CHECK constraints are NOT — a second
-- paste will fail on "relation already exists" / "constraint already
-- exists". Apply once. Also: run the pre-check query from
-- docs/APPLY_MIGRATIONS.md BEFORE this file if the database already has
-- patient rows (the new patients_phone_canonical_format CHECK will reject
-- the whole migration if any existing row fails it).

-- ---------------------------------------------------------------------------
-- Addendum 13, item 1: is_pharmacy_visible_visit — a STABLE SECURITY DEFINER
-- policy helper (same pattern as is_own_visit in migration 0004), so other
-- policies that need "is this visit pharmacy-visible?" can call it without
-- re-running a subquery against the `visits` table under the CALLER's own
-- RLS. That distinction matters: an RLS policy's subquery against another
-- RLS-protected table is evaluated under the QUERYING ROLE's own visibility
-- of that table, not as an unrestricted check — so once a role has no base
-- SELECT policy on `visits` at all (pharmacy, after this migration drops
-- visits_select_pharmacy_scoped below), any OTHER policy that re-derives
-- pharmacy's visibility via `exists (select 1 from visits where ...)` quietly
-- starts returning zero rows for that role, even though the policy's own
-- condition looks correct. A SECURITY DEFINER function runs with the
-- function owner's privileges, bypassing RLS internally, so it can answer
-- the visibility question once, correctly, and other policies simply call
-- it rather than re-deriving it against the RLS-protected table.
-- ---------------------------------------------------------------------------
create or replace function is_pharmacy_visible_visit(p_visit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select current_profile_role() in ('pharmacy', 'admin')
    and exists (
      select 1 from visits
      where id = p_visit_id and (status = 'prescribed' or status = 'dispensed')
    );
$$;

revoke execute on function is_pharmacy_visible_visit(uuid) from public, anon;
grant execute on function is_pharmacy_visible_visit(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- C1: visits — drop the catch-all write policy and revoke the table-level
-- privilege outright. Every visit write must go through a SECURITY DEFINER
-- RPC from here on; a direct `.from("visits").update(...)` in any adapter
-- would now fail even for admin.
-- ---------------------------------------------------------------------------
drop policy if exists visits_write_staff on visits;
revoke insert, update, delete on visits from authenticated;
-- visits_insert_reception_admin is now unreachable (no INSERT privilege to
-- check it against) but left in place — harmless, and register_patient_and_visit
-- already runs as SECURITY DEFINER so it never needed the grant anyway.

-- Vitals autosave used to write directly to visits.vitals from the TS adapter
-- (autosaveVisitDraft), relying on visits_write_staff. Replace that one
-- legitimate direct-write use with its own narrow RPC: only the assigned
-- doctor, only while the visit is still in_consultation (matches the existing
-- draft-until-finish semantics — vitals are not meant to be editable after
-- Finish, same as every other draft field).
create or replace function autosave_visit_vitals(p_visit_id uuid, p_vitals jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
begin
  select * into v_visit from visits where id = p_visit_id;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if current_profile_role() <> 'doctor' or v_visit.doctor_id <> auth.uid() then
    raise exception 'FORBIDDEN: only the assigned doctor may autosave vitals.';
  end if;
  if v_visit.status <> 'in_consultation' then
    raise exception 'INVALID_TRANSITION: vitals can only be autosaved during consultation.';
  end if;
  update visits set vitals = p_vitals where id = p_visit_id;
end;
$$;

revoke execute on function autosave_visit_vitals(uuid, jsonb) from public, anon;
grant execute on function autosave_visit_vitals(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- C1: medicines — drop the direct write/insert policies and revoke the
-- privilege. units_per_pack/code/name/is_active now change only via the
-- existing admin RPCs (create_medicine, rename_list_item, deactivate_list_item
-- — all already SECURITY DEFINER with their own admin-only check and already
-- called by the TS adapter, so no new RPC is needed here); price/stock
-- already went through stock_in/adjust_stock only, per migration 0009's
-- column lockdown trigger. company and units_per_pack had no dedicated edit
-- RPC before this point either, but nothing in the app UI calls a direct
-- update for them — only create_medicine sets them, at creation time — so
-- removing the direct-write policy does not remove any UI capability.
-- ---------------------------------------------------------------------------
drop policy if exists medicines_write_pharmacy_admin on medicines;
drop policy if exists medicines_insert_admin on medicines;
revoke insert, update, delete on medicines from authenticated;

-- ---------------------------------------------------------------------------
-- C1: patients — no existing RPC covers update_patient, so add one and drop
-- the direct write/insert policies that update_patient relied on. Phone gets
-- a CHECK pinning the canonical normalize_pk_phone() output shape: "92" +
-- a 10-digit mobile (923xxxxxxxxx, 12 digits) or a 9-10 digit landline
-- national number (92xxxxxxxxx/92xxxxxxxxxx, 11-12 digits) — i.e. always
-- starts with "92" and is 11 or 12 digits total, matching normalizePkPhone's
-- output contract exactly (never "+", never a leading "0").
--
-- Addendum 13, item 5b: this CHECK is added with `alter table ... add
-- constraint` (not NOT VALID), so Postgres validates it against every
-- EXISTING row at migration time — if any already-stored patients.phone
-- value doesn't match, this migration fails outright rather than silently
-- skipping validation. BEFORE applying this migration (0017) to any database
-- that already has patient rows (i.e. not a fresh database), run this
-- pre-check query first and fix or review any rows it returns:
--
--   select id, patient_code, phone from patients where phone !~ '^92[0-9]{9,10}$';
--
-- If that query returns any rows, this migration will fail at the `alter
-- table patients add constraint` statement below until those rows are
-- corrected (e.g. by re-running them through normalize_pk_phone()).
-- ---------------------------------------------------------------------------
alter table patients add constraint patients_phone_canonical_format check (phone ~ '^92[0-9]{9,10}$');

create or replace function update_patient(
  p_patient_id uuid,
  p_full_name text default null,
  p_phone text default null,
  p_phone_display text default null,
  p_age int default null,
  p_gender text default null,
  p_address text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() not in ('receptionist', 'admin') then
    raise exception 'FORBIDDEN: only reception/admin may update patients.';
  end if;
  if p_gender is not null and p_gender not in ('male', 'female', 'other') then
    raise exception 'VALIDATION_ERROR: invalid gender.';
  end if;
  update patients set
    full_name = coalesce(p_full_name, full_name),
    phone = coalesce(p_phone, phone),
    phone_display = coalesce(p_phone_display, phone_display),
    age = coalesce(p_age, age),
    gender = coalesce(p_gender, gender),
    address = coalesce(p_address, address),
    updated_at = now()
  where id = p_patient_id;
  if not found then raise exception 'NOT_FOUND: patient not found.'; end if;
  perform write_audit_log(auth.uid(), 'patient_updated', 'patient', p_patient_id::text, null);
end;
$$;

revoke execute on function update_patient(uuid, text, text, text, int, text, text) from public, anon;
grant execute on function update_patient(uuid, text, text, text, int, text, text) to authenticated;

drop policy if exists patients_write_reception_admin on patients;
drop policy if exists patients_insert_reception_admin on patients;
revoke update on patients from authenticated;
-- INSERT stays available to authenticated for register_patient_and_visit's
-- SECURITY DEFINER path — but with no permissive INSERT policy remaining, a
-- direct client-side .from("patients").insert(...) is still rejected by RLS
-- even though the table-level privilege exists; the RPC itself runs as the
-- function owner, bypassing RLS the same way every other RPC here does.

-- ---------------------------------------------------------------------------
-- C2: pharmacy's column/row limits enforced IN THE DB, not just by RLS
-- policies the TS adapter chooses to query around. Drop the RLS-policy-based
-- scoping entirely and replace both pharmacy views with NON-security_invoker
-- views: owned by postgres (the migration-running role), security_barrier =
-- true, with their own explicit filter condition baked directly into the
-- view (not relying on the base table's RLS at query time at all). A
-- security_invoker view only re-applies the base table's RLS as the calling
-- role sees it — correct, but it means the view's safety is only as strong
-- as whatever RLS policy exists on the base table at any given moment; a
-- future change to patients/visits/bills RLS could silently widen what the
-- view exposes. A security_barrier, non-invoker view's filter is fixed by
-- the view definition itself (runs as the view owner, postgres), so pharmacy
-- never gets more than these explicit columns/rows no matter what the base
-- table's own RLS policies later become.
-- ---------------------------------------------------------------------------
drop policy if exists patients_select_pharmacy_scoped on patients;
drop policy if exists visits_select_pharmacy_scoped on visits;
drop policy if exists bill_items_select on bill_items; -- recreated below unchanged; dropped only so it can be redefined after bills_select is narrowed, same migration ordering concern
drop view if exists pharmacy_patient_view;
drop view if exists pharmacy_visit_view;

-- bills_select: remove 'pharmacy' — pharmacy's bill access now goes only
-- through pharmacy_bill_view below, never the base bills table (which also
-- carries consultation_fee/grand_total, explicitly excluded from pharmacy's view).
drop policy if exists bills_select on bills;
create policy bills_select on bills
  for select
  using (current_profile_role() in ('receptionist', 'admin'));

-- bill_items itself carries no consultation_fee/grand_total (just medicine
-- lines), so pharmacy keeps direct access to it even though bills_select no
-- longer includes pharmacy — this policy checks current_profile_role()
-- directly rather than re-deriving visibility through a `bills` subquery,
-- which would otherwise silently go to zero rows for pharmacy now that
-- bills_select excludes it (an RLS policy's subquery against another table
-- is itself subject to that table's own RLS for the querying role).
create policy bill_items_select on bill_items for select
  using (current_profile_role() in ('receptionist', 'admin', 'pharmacy'));

-- Addendum 13, item 1 — the actual bug fix: visit_medicines_select_pharmacy_
-- scoped (migration 0011) re-derives pharmacy's visit visibility via
-- `exists (select 1 from visits v where v.id = ... and v.status in (...))`.
-- That subquery is evaluated under pharmacy's OWN visibility of `visits`,
-- which dropping visits_select_pharmacy_scoped (above) just took to zero —
-- so without this fix, pharmacy would see zero visit_medicines rows for
-- every visit, i.e. could never read a prescription at all. Replaced with
-- the is_pharmacy_visible_visit() helper defined near the top of this file,
-- which answers the same question as a SECURITY DEFINER call instead of a
-- policy-to-policy subquery.
drop policy if exists visit_medicines_select_pharmacy_scoped on visit_medicines;
create policy visit_medicines_select_pharmacy_scoped on visit_medicines for select
  using (is_pharmacy_visible_visit(visit_medicines.visit_id));

create view pharmacy_patient_view with (security_invoker = false, security_barrier = true) as
  select p.id, p.patient_code, p.full_name
  from patients p
  where current_profile_role() in ('pharmacy', 'admin')
    and exists (
      select 1 from visits v
      where v.patient_id = p.id
        and (v.status = 'prescribed' or v.status = 'dispensed')
    );
alter view pharmacy_patient_view owner to postgres;
revoke all on pharmacy_patient_view from anon, public;
grant select on pharmacy_patient_view to authenticated;

create view pharmacy_visit_view with (security_invoker = false, security_barrier = true) as
  select id, patient_id, doctor_id, status, prescribed_at, charges_finalized_at, dispensed_at, created_at, updated_at
  from visits
  where current_profile_role() in ('pharmacy', 'admin')
    and (status = 'prescribed' or status = 'dispensed');
alter view pharmacy_visit_view owner to postgres;
revoke all on pharmacy_visit_view from anon, public;
grant select on pharmacy_visit_view to authenticated;

-- New: pharmacy_bill_view — pharmacy never had a safe bill projection before
-- (it read bills directly, which also carries consultation_fee and grand_total,
-- both out of scope for pharmacy per the rest of this design). NO
-- consultation_fee, NO grand_total.
create view pharmacy_bill_view with (security_invoker = false, security_barrier = true) as
  select b.id, b.bill_number, b.visit_id, b.medicine_subtotal, b.discount_percent, b.discount_amount, b.medicine_total, b.created_at
  from bills b
  where current_profile_role() in ('pharmacy', 'admin');
alter view pharmacy_bill_view owner to postgres;
revoke all on pharmacy_bill_view from anon, public;
grant select on pharmacy_bill_view to authenticated;

-- ---------------------------------------------------------------------------
-- C3: Realtime. Per the official docs (supabase.com/docs/guides/realtime/
-- postgres-changes, "Prepare a table" / quick-start step 3), Realtime's
-- Postgres Changes feature only reads the publication literally named
-- `supabase_realtime` — tables must be added to that exact publication via
-- `alter publication supabase_realtime add table ...`; a differently-named
-- publication (the custom `supabase_realtime_visits` created in migration
-- 0012) is never read by Realtime at all, so that migration's column-
-- restriction approach silently did nothing — every subscriber would in fact
-- receive zero events (not a leak, but a dead feature). The docs also do not
-- document or support a column-restricted publication (`ADD TABLE t (col1,
-- col2)`) for Realtime specifically, so that is not a safe substitute either.
--
-- Fix: add `visits` to the real `supabase_realtime` publication (whole
-- table — every column, since that's the only form Realtime documents
-- support), and drop the non-functional custom publication. The column-leak
-- risk this reopens (every subscriber's raw payload would include
-- consultation_fee/vitals/receipt_number) is pushed to the client side
-- instead: every real client must subscribe using Realtime's documented
-- `select` parameter to request only the non-sensitive columns
-- (id, patient_id, doctor_id, status, charges_finalized_at, prescribed_at,
-- updated_at) — "The listed columns must be selectable by the subscribing
-- role" per the docs, so a pharmacy/doctor session's own RLS-scoped row
-- visibility still applies on top of this. Clients continue to treat the
-- event purely as a refetch signal and always re-fetch the real data through
-- the normal RLS-scoped query, so no additional trust is placed in the
-- realtime payload's contents either way.
-- ---------------------------------------------------------------------------
drop publication if exists supabase_realtime_visits;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table visits;
  else
    -- supabase_realtime is created automatically by the Supabase platform;
    -- it does not exist on local PGlite. Nothing to add it to here.
    raise notice 'supabase_realtime publication not present — skipping (expected on local PGlite, not on real Supabase).';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Addendum 13, item 2: the postgres_changes fix above does not actually help
-- pharmacy. Postgres Changes (the ADD TABLE visits approach) delivers events
-- by re-running the subscribing ROLE's own RLS against the changed row —
-- pharmacy has no base-table SELECT on visits at all (closed in C1/C2 above),
-- so pharmacy receives zero postgres_changes events for visits, full stop.
-- The client-side `select` column-filter parameter mentioned in the C3 note
-- above is not a security boundary either way — a client can simply omit it
-- and request every column, so it was never something to rely on for pharmacy
-- specifically (it remains useful only as payload-size hygiene for roles that
-- already have row-level access, i.e. doctor/reception).
--
-- Fix, per Addendum 9's original design and the official docs (quotes below
-- from https://supabase.com/docs/guides/realtime/broadcast and
-- https://supabase.com/docs/guides/realtime/authorization, fetched for this
-- migration): use "Broadcast from the Database" instead, which sends a
-- purpose-built, minimal payload rather than exposing row contents.
--   - `realtime.send(payload, event, topic, private)` "inserts a message into
--     realtime.messages without a specific format" — called from a trigger,
--     it can carry exactly the two fields pharmacy needs, nothing else.
--   - Authorization is enforced by "adding Row Level Security policies to the
--     realtime.messages table" — "To join a Broadcast Channel, a user must
--     have read (select) permission on the Channel topic." This is a real
--     database-level RLS check, evaluated against realtime.messages itself,
--     not against visits — so it is not vulnerable to the same "subquery
--     against a table the role can't see" trap as item 1's bug.
--   - Channels used this way must be private: "In your client, instantiate
--     the Realtime Channel with the config option private: true", and project-
--     wide "you need to disable the 'Allow public access' setting in Realtime
--     Settings" for private channels to be enforced at all (a manual
--     dashboard/API step, not something a migration can set).
--
-- Design: an AFTER UPDATE trigger on visits, firing only when status or
-- charges_finalized_at actually changed, sends {visit_id, status} (nothing
-- else — no patient name, no money, no vitals) to the fixed topic
-- 'pharmacy-queue'. Postgres_changes stays in place for doctor/reception on
-- visits (they already have base-table SELECT via RLS, so it works correctly
-- for them) plus the existing ~10s polling fallback for everyone, unchanged.
-- ---------------------------------------------------------------------------
create or replace function broadcast_visit_change_to_pharmacy()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (tg_op = 'UPDATE' and (new.status is distinct from old.status or new.charges_finalized_at is distinct from old.charges_finalized_at))
     or tg_op = 'INSERT' then
    perform realtime.send(
      jsonb_build_object('visit_id', new.id, 'status', new.status),
      'visit_changed',
      'pharmacy-queue',
      true
    );
  end if;
  return null;
end;
$$;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'realtime') and exists (
    select 1 from information_schema.routines where routine_schema = 'realtime' and routine_name = 'send'
  ) then
    create trigger trg_broadcast_visit_change_to_pharmacy
      after insert or update on visits
      for each row execute function broadcast_visit_change_to_pharmacy();
  else
    -- realtime.send() only exists on the real Supabase platform (the
    -- Realtime extension's schema); local PGlite has no `realtime` schema at
    -- all. Skip creating the trigger locally rather than failing the
    -- migration — the broadcast function above is still created (it is
    -- harmless to have defined but untriggered), only the trigger that would
    -- fire it is conditional.
    raise notice 'realtime.send() not available — skipping trigger creation (expected on local PGlite, not on real Supabase).';
  end if;
end;
$$;

-- RLS on realtime.messages: only pharmacy/admin may receive the
-- 'pharmacy-queue' topic. This follows the exact documented pattern (a SELECT
-- policy on realtime.messages gates subscription to a topic) — guarded the
-- same way as the trigger above, since realtime.messages does not exist on
-- local PGlite either.
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'realtime') and exists (
    select 1 from information_schema.tables where table_schema = 'realtime' and table_name = 'messages'
  ) then
    execute $pol$
      create policy "pharmacy_admin_can_receive_pharmacy_queue" on realtime.messages
        for select
        to authenticated
        using (
          realtime.topic() = 'pharmacy-queue'
          and current_profile_role() in ('pharmacy', 'admin')
        );
    $pol$;
  else
    raise notice 'realtime.messages not available — skipping RLS policy (expected on local PGlite, not on real Supabase).';
  end if;
end;
$$;

-- Manual, one-time, dashboard/project-level steps this migration cannot
-- perform (documented here, not executable SQL):
--   1. In Realtime Settings, disable "Allow public access" so private
--      channels are actually enforced (per the authorization doc quote above).
--   2. The pharmacy-facing client must subscribe with
--      supabase.channel('pharmacy-queue', { config: { private: true } })
--      and call supabase.realtime.setAuth() first, per the docs.
-- Clients (pharmacy included) still treat every received event — whichever
-- channel it came from — purely as a "something changed, refetch now" signal,
-- and always re-fetch the real data through the normal RLS/view-scoped query;
-- no trust is placed in the broadcast payload's contents beyond "go refetch".

-- ---------------------------------------------------------------------------
-- Addendum 13, item 5c: visit_charges is the one table this migration (and
-- every migration before it) left with BOTH table-level INSERT/UPDATE/DELETE
-- privilege granted to authenticated (from 0011's blanket grant, never
-- revoked for this table) AND a genuinely permissive write policy
-- (visit_charges_write_reception_admin, `for all`, role = receptionist/admin
-- + visit is prescribed and not yet finalized). Unlike every other closed
-- table, that policy's `using`/`with check` clauses only re-check role and
-- visit state — they do NOT enforce save_visit_charges' business rules:
-- amount >= 0, a non-empty description, the "consultation/test lines are
-- edited, never deleted" invariant, or that a 'consultation'/'test' line
-- can't be freely inserted/duplicated. A direct client UPDATE/INSERT/DELETE
-- from a legitimate reception session — same role, same visit state the
-- policy checks — can bypass all of that: e.g. `update visit_charges set
-- amount = -500 ...`, or `delete from visit_charges where line_type =
-- 'consultation'`, or inserting a second 'consultation' line. Closed the
-- same way as every other table in this migration: no direct write, only
-- through save_visit_charges (already SECURITY DEFINER, already does the
-- validation above).
-- ---------------------------------------------------------------------------
drop policy if exists visit_charges_write_reception_admin on visit_charges;
revoke insert, update, delete on visit_charges from authenticated;

-- Addendum 13, item 5a: import_opening_stock (migration 0009) is also a
-- service-role-only function and was relying on Supabase's default
-- privileges for service_role rather than an explicit grant — add one here,
-- guarded the same way as the three whatsapp-reminder helpers in 0016.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function import_opening_stock(uuid, numeric, uuid) to service_role;
  else
    raise notice 'service_role not present — skipping explicit grant (expected on local PGlite, not on real Supabase).';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Addendum 16, item 2: verification. Expect the first query to return
-- exactly 1 row (is_pharmacy_visible_visit's argument list). Expect the
-- second to return exactly 1 row with constraint_name
-- 'patients_phone_canonical_format'.
-- ---------------------------------------------------------------------------
select proname, pg_get_function_arguments(oid) from pg_proc where proname = 'is_pharmacy_visible_visit';
select conname from pg_constraint where conname = 'patients_phone_canonical_format';


