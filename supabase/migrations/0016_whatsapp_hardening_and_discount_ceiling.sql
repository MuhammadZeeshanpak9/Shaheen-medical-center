-- Addendum 12, sections A and B: hardens the WhatsApp reminder system and the
-- pharmacy discount feature added in migration 0014. Does NOT rewrite 0014/0015
-- (per Addendum 12's instruction, changes land in a new migration), except where
-- the change only touches those not-yet-applied files' own Edge Function/cron
-- setup notes (0015 is edited directly below, since it has not been applied
-- anywhere and is not yet a "past" migration in any real deployment).
--
-- Addendum 16, item 2: NOT SAFE TO RE-RUN. `alter table ... add column`
-- (max_discount_percent, claimed_at, twilio_message_sid) and `create table`
-- (none new here, but see below) will raise "already exists" on a second
-- paste; the `create or replace function` bodies and `grant`/`revoke`
-- statements ARE individually safe to repeat, but the column adds are not —
-- treat the whole file as apply-once.

-- ---------------------------------------------------------------------------
-- A1: whatsapp_reminders_enabled must default to FALSE, not TRUE. Admin turns
-- it on only after Twilio is actually configured. Existing column default is
-- changed going forward; this migration does not touch already-dispensed data.
-- ---------------------------------------------------------------------------
alter table app_settings alter column whatsapp_reminders_enabled set default false;
update app_settings set whatsapp_reminders_enabled = false where id = 1;

-- ---------------------------------------------------------------------------
-- A2c: prevent double-send when two cron-triggered runs overlap. Add a
-- 'sending' status + claimed_at, so a reminder is atomically claimed before
-- Twilio is ever called, and a run that dies mid-flight doesn't leave it
-- claimable by two runs at once.
-- ---------------------------------------------------------------------------
-- Addendum 16, item 1: the new 'sending' value IS referenced later in this
-- same file (claim_whatsapp_reminders' "set status = 'sending'"), but that
-- reference is safe to paste as one query: it's a string literal inside a
-- function BODY, cast to the enum only when the function is later CALLED,
-- not when CREATE FUNCTION itself runs. Postgres only restricts using a
-- just-added enum value within the SAME transaction for an immediate
-- cast/comparison evaluated at DDL time (e.g. a literal INSERT ... VALUES
-- ('sending'::whatsapp_reminder_status) right here) — a deferred reference
-- inside a plpgsql function body doesn't hit that restriction on any
-- supported Postgres version. Nothing in this file casts 'sending' directly.
alter type whatsapp_reminder_status add value if not exists 'sending';
alter table whatsapp_reminders add column claimed_at timestamptz;

-- ---------------------------------------------------------------------------
-- Addendum 13, item 4c: record Twilio's message sid on a successful send, so a
-- 'sent' row can be cross-referenced against Twilio's own logs/status
-- callbacks later. This is NOT a delivery confirmation — Twilio accepting the
-- message for sending is all "sent" ever meant here; the Admin UI must label
-- it "Accepted by Twilio" rather than "Delivered" or plain "Sent".
-- ---------------------------------------------------------------------------
alter table whatsapp_reminders add column twilio_message_sid text;

-- ---------------------------------------------------------------------------
-- A2c: atomic claim RPC — the Edge Function calls this instead of SELECTing
-- pending rows and UPDATEing them separately, which would race under two
-- overlapping runs. FOR UPDATE SKIP LOCKED means two concurrent callers never
-- claim the same row twice, even without the Edge Function's own singleton
-- scheduling. Returns at most p_limit rows (Addendum 12, A2e caps this at 25
-- from the caller side, but the RPC itself accepts any limit the caller passes
-- — the 25 cap is enforced by the Edge Function always passing 25).
-- ---------------------------------------------------------------------------
create or replace function claim_whatsapp_reminders(p_limit int default 25)
returns table (id uuid, visit_id uuid, patient_id uuid, kind whatsapp_reminder_kind, scheduled_for timestamptz)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  update whatsapp_reminders w
  set status = 'sending', claimed_at = now()
  from (
    select r.id
    from whatsapp_reminders r
    where r.status = 'pending'
      and r.scheduled_for <= now()
    order by r.scheduled_for
    limit p_limit
    for update skip locked
  ) due
  where w.id = due.id
  returning w.id, w.visit_id, w.patient_id, w.kind, w.scheduled_for;
end;
$$;

-- Only the service role (Edge Function) calls this — never a client session.
revoke execute on function claim_whatsapp_reminders(int) from public, anon, authenticated;
-- Addendum 13, item 5a: explicit grant to service_role rather than relying on
-- Supabase's default privileges for that role — service_role does not exist
-- on local PGlite, so guard the grant the same way every other
-- platform-only-object check in this migration set is guarded.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function claim_whatsapp_reminders(int) to service_role;
  else
    raise notice 'service_role not present — skipping explicit grant (expected on local PGlite, not on real Supabase).';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- A2b: expire reminders whose scheduled_for is more than 2 hours in the past
-- instead of ever sending them late. Callable by the Edge Function before it
-- claims anything, and by the one-time cleanup step the cron activation
-- instructions (0015) ask the operator to run before enabling the cron job.
-- ---------------------------------------------------------------------------
create or replace function expire_stale_whatsapp_reminders()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  update whatsapp_reminders
  set status = 'cancelled', error_message = 'expired, not sent'
  where status = 'pending'
    and scheduled_for < now() - interval '2 hours';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function expire_stale_whatsapp_reminders() from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function expire_stale_whatsapp_reminders() to service_role;
  else
    raise notice 'service_role not present — skipping explicit grant (expected on local PGlite, not on real Supabase).';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- A2c: a row stuck in 'sending' for more than 15 minutes (the Edge Function
-- crashed or timed out after claiming but before recording an outcome)
-- becomes 'failed' — never retried automatically, since an automatic retry
-- could duplicate a message that actually went out before the crash.
-- ---------------------------------------------------------------------------
create or replace function fail_stuck_whatsapp_reminders()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  update whatsapp_reminders
  set status = 'failed', error_message = 'stuck, not auto-retried'
  where status = 'sending'
    and claimed_at < now() - interval '15 minutes';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function fail_stuck_whatsapp_reminders() from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function fail_stuck_whatsapp_reminders() to service_role;
  else
    raise notice 'service_role not present — skipping explicit grant (expected on local PGlite, not on real Supabase).';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- A3: REVOKE insert/update/delete on whatsapp_reminders from authenticated
-- explicitly. The 0014 RLS policy already only grants SELECT to admin, but
-- 0011_rls.sql's blanket `grant select, insert, update, delete on all tables
-- in schema public to authenticated` (narrowed "by RLS below") means
-- authenticated nominally holds insert/update/delete privilege on this table
-- too, relying entirely on the absence of a permissive RLS policy to block it.
-- Revoking the privilege outright removes that reliance — even a buggy future
-- RLS policy addition could never reopen a write path for authenticated.
-- ---------------------------------------------------------------------------
revoke insert, update, delete on whatsapp_reminders from authenticated;
-- The RPCs that write here (dispense_visit, claim_whatsapp_reminders, the
-- expire/fail helpers above) are all SECURITY DEFINER, so they write as the
-- function owner (postgres), not as the calling authenticated/service role —
-- this revoke does not affect them.

-- Bug fix (pre-dates Addendum 12, inherited from migration 0014): 0014 added
-- the whatsapp_reminders_select_admin RLS policy but never GRANTed SELECT on
-- the table itself to authenticated. A table created after 0011's one-time
-- blanket grant does not retroactively receive it — RLS only narrows an
-- existing table-level privilege, it does not substitute for one. Without
-- this grant, even an admin session gets "permission denied for table
-- whatsapp_reminders" before RLS is ever evaluated, making the admin-only
-- policy completely unreachable by anyone, including admin.
grant select on whatsapp_reminders to authenticated;

-- ---------------------------------------------------------------------------
-- B1: dispense_visit must raise VALIDATION_ERROR when p_discount_percent IS
-- NULL, not silently coalesce it to 0 or crash with a cast error. Also folds
-- in B4 (max_discount_percent ceiling) into the same function body, since
-- both belong in dispense_visit's existing discount-validation block.
-- ---------------------------------------------------------------------------
alter table app_settings add column max_discount_percent numeric not null default 100 check (max_discount_percent >= 0 and max_discount_percent <= 100);

create or replace function dispense_visit(
  p_visit_id uuid,
  p_lines jsonb,
  p_added_lines jsonb default '[]'::jsonb,
  p_discount_percent numeric default 0
)
returns table (bill_id uuid, bill_number bigint, medicine_total numeric, grand_total numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
  v_line jsonb;
  v_vm visit_medicines;
  v_medicine medicines;
  v_med_id uuid;
  v_base_units numeric;
  v_aggregated jsonb := '{}'::jsonb;
  v_sources jsonb := '{}'::jsonb;
  v_billable_count int;
  v_lines_count int;
  v_added_lines_count int;
  v_medicine_subtotal numeric := 0;
  v_discount_amount numeric;
  v_medicine_total numeric;
  v_charges_total numeric;
  v_bill_id uuid;
  v_bill_number bigint;
  v_med_ids uuid[];
  v_now timestamptz := now();
  v_max_discount numeric;
begin
  if current_profile_role() not in ('pharmacy', 'admin') then raise exception 'FORBIDDEN: only pharmacy/admin may dispense.'; end if;

  -- B1: NULL is rejected explicitly rather than relying on a cast/comparison
  -- to fail incidentally — `null < 0` and `null > 100` are both NULL (not
  -- true), so without this check a NULL discount would silently pass every
  -- other guard and be treated as "no discount" by the arithmetic below,
  -- which is the wrong behavior for a caller that meant to pass a real value.
  if p_discount_percent is null then
    raise exception 'VALIDATION_ERROR: discount percent is required.';
  end if;
  if p_discount_percent < 0 or p_discount_percent > 100 then
    raise exception 'VALIDATION_ERROR: discount must be between 0 and 100.';
  end if;

  select max_discount_percent into v_max_discount from app_settings where id = 1;
  if p_discount_percent > v_max_discount then
    raise exception 'VALIDATION_ERROR: discount % exceeds the configured maximum of %.', p_discount_percent, v_max_discount;
  end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_visit.status <> 'prescribed' then raise exception 'INVALID_TRANSITION: visit is not ready to dispense.'; end if;

  select count(*) into v_lines_count from jsonb_array_elements(p_lines);
  select count(*) into v_added_lines_count from jsonb_array_elements(p_added_lines);
  select count(*) into v_billable_count from visit_medicines where visit_id = p_visit_id and medicine_id is not null;
  if v_lines_count = 0 and v_added_lines_count = 0 and v_billable_count > 0 then
    raise exception 'VALIDATION_ERROR: at least one medicine must be dispensed when billable lines exist.';
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    select * into v_vm from visit_medicines where id = (v_line->>'visitMedicineId')::uuid and visit_id = p_visit_id;
    if v_vm is null then raise exception 'VALIDATION_ERROR: a line does not belong to this visit.'; end if;
    if v_vm.medicine_id is null then raise exception 'VALIDATION_ERROR: free-text medicines cannot be dispensed.'; end if;

    select * into v_medicine from medicines where id = v_vm.medicine_id;
    v_base_units := case when (v_line->>'isPack')::boolean then (v_line->>'quantity')::numeric * v_medicine.units_per_pack else (v_line->>'quantity')::numeric end;

    v_aggregated := jsonb_set(
      v_aggregated,
      array[v_vm.medicine_id::text],
      to_jsonb(coalesce((v_aggregated->(v_vm.medicine_id::text))::numeric, 0) + v_base_units)
    );
    v_sources := jsonb_set(v_sources, array[v_vm.medicine_id::text], to_jsonb('prescribed'::text));
  end loop;

  for v_line in select * from jsonb_array_elements(p_added_lines) loop
    select * into v_medicine from medicines where id = (v_line->>'medicineId')::uuid;
    if v_medicine is null then raise exception 'NOT_FOUND: medicine not found.'; end if;
    if not v_medicine.is_active then raise exception 'VALIDATION_ERROR: medicine is not active.'; end if;

    v_base_units := case when (v_line->>'isPack')::boolean then (v_line->>'quantity')::numeric * v_medicine.units_per_pack else (v_line->>'quantity')::numeric end;

    v_aggregated := jsonb_set(
      v_aggregated,
      array[v_medicine.id::text],
      to_jsonb(coalesce((v_aggregated->(v_medicine.id::text))::numeric, 0) + v_base_units)
    );
    if not (v_sources ? v_medicine.id::text) then
      v_sources := jsonb_set(v_sources, array[v_medicine.id::text], to_jsonb('pharmacy_added'::text));
    end if;
  end loop;

  select array_agg(key::uuid order by key) into v_med_ids from jsonb_object_keys(v_aggregated) as key;

  if v_med_ids is not null then
    for v_med_id in select unnest(v_med_ids) loop
      select * into v_medicine from medicines where id = v_med_id for update;
      if v_medicine.stock_on_hand < (v_aggregated->(v_med_id::text))::numeric then
        raise exception 'INSUFFICIENT_STOCK: insufficient stock for % (available %, requested %).',
          v_medicine.name, v_medicine.stock_on_hand, (v_aggregated->(v_med_id::text))::numeric;
      end if;
    end loop;
  end if;

  select coalesce(sum(amount), 0) into v_charges_total from visit_charges where visit_id = p_visit_id;

  v_bill_number := nextval('bill_number_seq');

  if v_med_ids is not null then
    for v_med_id in select unnest(v_med_ids) loop
      select * into v_medicine from medicines where id = v_med_id;
      declare
        v_needed numeric := (v_aggregated->(v_med_id::text))::numeric;
        v_line_total numeric := round(v_needed * v_medicine.price_per_unit, 2);
      begin
        perform set_config('app.allow_stock_write', 'true', true);
        update medicines set stock_on_hand = stock_on_hand - v_needed where id = v_med_id;
        perform set_config('app.allow_stock_write', 'false', true);

        insert into stock_movements (medicine_id, movement_type, quantity, actor_id, visit_id)
        values (v_med_id, 'sale', -v_needed, auth.uid(), p_visit_id);

        v_medicine_subtotal := v_medicine_subtotal + v_line_total;
      end;
    end loop;
  end if;

  v_discount_amount := round(v_medicine_subtotal * (p_discount_percent / 100), 2);
  v_medicine_total := round(v_medicine_subtotal - v_discount_amount, 2);

  insert into bills (bill_number, visit_id, consultation_fee, medicine_subtotal, discount_percent, discount_amount, medicine_total, grand_total)
  values (v_bill_number, p_visit_id, v_charges_total, v_medicine_subtotal, p_discount_percent, v_discount_amount, v_medicine_total, round(v_charges_total + v_medicine_total, 2))
  returning id into v_bill_id;

  if v_med_ids is not null then
    for v_med_id in select unnest(v_med_ids) loop
      select * into v_medicine from medicines where id = v_med_id;
      insert into bill_items (bill_id, medicine_id, quantity_base_units, price_per_unit, line_total, source)
      values (
        v_bill_id, v_med_id, (v_aggregated->(v_med_id::text))::numeric, v_medicine.price_per_unit,
        round((v_aggregated->(v_med_id::text))::numeric * v_medicine.price_per_unit, 2),
        (v_sources->>(v_med_id::text))::bill_item_source
      );
    end loop;
  end if;

  update visits set status = 'dispensed', dispensed_at = v_now where id = p_visit_id;

  -- B3: write the discount math into the audit_log details of visit_dispensed.
  perform write_audit_log(auth.uid(), 'visit_dispensed', 'visit', p_visit_id::text, jsonb_build_object(
    'billId', v_bill_id,
    'medicineSubtotal', v_medicine_subtotal,
    'discountPercent', p_discount_percent,
    'discountAmount', v_discount_amount,
    'medicineTotal', v_medicine_total
  ));

  if exists (select 1 from jsonb_array_elements(p_added_lines)) then
    perform write_audit_log(auth.uid(), 'pharmacy_medicines_added', 'visit', p_visit_id::text, jsonb_build_object('billId', v_bill_id, 'addedLines', p_added_lines));
  end if;

  -- Schedule the two WhatsApp follow-up reminders — BOTH measured from
  -- dispensed_at (v_now): reminder 1 at +1h, reminder 2 at +24h. Only
  -- inserted when the clinic hasn't disabled them (now defaults to FALSE —
  -- Addendum 12, A1 — so this never fires until admin opts in).
  if (select whatsapp_reminders_enabled from app_settings where id = 1) then
    insert into whatsapp_reminders (visit_id, patient_id, kind, status, scheduled_for)
    values
      (p_visit_id, v_visit.patient_id, '1h', 'pending', v_now + interval '1 hour'),
      (p_visit_id, v_visit.patient_id, '24h', 'pending', v_now + interval '24 hours')
    on conflict (visit_id, kind) do nothing;
  end if;

  return query select v_bill_id, v_bill_number, v_medicine_total, round(v_charges_total + v_medicine_total, 2);
end;
$$;

revoke execute on function dispense_visit(uuid, jsonb, jsonb, numeric) from public, anon;
grant execute on function dispense_visit(uuid, jsonb, jsonb, numeric) to authenticated;

-- ---------------------------------------------------------------------------
-- B4: max_discount_percent is editable via update_settings (admin only).
-- ---------------------------------------------------------------------------
create or replace function update_settings(
  p_clinic_name text,
  p_clinic_address text,
  p_clinic_phone text,
  p_default_consultation_fee numeric,
  p_receipt_footer text,
  p_whatsapp_reminders_enabled boolean default null,
  p_max_discount_percent numeric default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may update settings.'; end if;

  if p_max_discount_percent is not null and (p_max_discount_percent < 0 or p_max_discount_percent > 100) then
    raise exception 'VALIDATION_ERROR: max discount percent must be between 0 and 100.';
  end if;

  update app_settings set
    clinic_name = coalesce(p_clinic_name, clinic_name),
    clinic_address = coalesce(p_clinic_address, clinic_address),
    clinic_phone = coalesce(p_clinic_phone, clinic_phone),
    default_consultation_fee = coalesce(p_default_consultation_fee, default_consultation_fee),
    receipt_footer = coalesce(p_receipt_footer, receipt_footer),
    whatsapp_reminders_enabled = coalesce(p_whatsapp_reminders_enabled, whatsapp_reminders_enabled),
    max_discount_percent = coalesce(p_max_discount_percent, max_discount_percent)
  where id = 1;

  perform write_audit_log(auth.uid(), 'settings_updated', 'settings', 'singleton', null);
end;
$$;

revoke execute on function update_settings(text, text, text, numeric, text, boolean, numeric) from public, anon;
grant execute on function update_settings(text, text, text, numeric, text, boolean, numeric) to authenticated;

drop function if exists update_settings(text, text, text, numeric, text, boolean);

-- ---------------------------------------------------------------------------
-- B2: CHECK that medicine_subtotal - discount_amount always equals
-- medicine_total, at the database level — not just trusted from the RPC's
-- own arithmetic. round() matches the RPC's own rounding so legitimately
-- rounded values (e.g. odd-cent subtotals) aren't rejected by floating drift.
-- ---------------------------------------------------------------------------
alter table bills add constraint bills_medicine_total_matches_subtotal_minus_discount
  check (round(medicine_subtotal - discount_amount, 2) = medicine_total);

-- ---------------------------------------------------------------------------
-- Addendum 16, item 2: verification. Expect exactly 3 rows: column_name
-- values 'claimed_at', 'max_discount_percent' (on app_settings, checked
-- separately below), and 'twilio_message_sid' are the new additions from
-- this file. First query: expect 2 rows (claimed_at, twilio_message_sid) on
-- whatsapp_reminders. Second query: expect 1 row (max_discount_percent) on
-- app_settings. Third query: expect 3 rows, one per function
-- (claim_whatsapp_reminders, expire_stale_whatsapp_reminders,
-- fail_stuck_whatsapp_reminders) confirming they exist.
-- ---------------------------------------------------------------------------
select column_name from information_schema.columns where table_name = 'whatsapp_reminders' and column_name in ('claimed_at', 'twilio_message_sid') order by column_name;
select column_name from information_schema.columns where table_name = 'app_settings' and column_name = 'max_discount_percent';
select proname from pg_proc where proname in ('claim_whatsapp_reminders', 'expire_stale_whatsapp_reminders', 'fail_stuck_whatsapp_reminders') order by proname;
