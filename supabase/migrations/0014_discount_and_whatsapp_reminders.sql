-- Adds pharmacy medicine-total discount support and the WhatsApp follow-up
-- reminder system (reminder 1 at dispensed_at + 1h, reminder 2 at
-- dispensed_at + 24h — both measured from the same anchor, dispense time),
-- scheduled via Supabase pg_cron + an Edge Function that sends through Twilio.
--
-- Addendum 16, item 2: NOT SAFE TO RE-RUN. The `alter table bills add
-- column medicine_subtotal numeric;` / `add column discount_percent ...` /
-- `add column discount_amount ...` statements, the `create type
-- whatsapp_reminder_kind`/`whatsapp_reminder_status` (Postgres has no
-- `CREATE TYPE IF NOT EXISTS`), and `create table whatsapp_reminders` will
-- all raise "already exists" on a second paste. Apply this file exactly once.

-- ---------------------------------------------------------------------------
-- Bills: discount columns
-- ---------------------------------------------------------------------------
alter table bills add column medicine_subtotal numeric;
alter table bills add column discount_percent numeric not null default 0 check (discount_percent >= 0 and discount_percent <= 100);
alter table bills add column discount_amount numeric not null default 0 check (discount_amount >= 0);

-- Backfill existing rows (pre-discount bills): subtotal == total, no discount.
update bills set medicine_subtotal = medicine_total where medicine_subtotal is null;
alter table bills alter column medicine_subtotal set not null;

-- ---------------------------------------------------------------------------
-- App settings: WhatsApp reminders master on/off switch only. The actual
-- message wording is NOT stored here and is NOT admin-editable — what the
-- patient receives is whichever Meta-approved Twilio Content template
-- TWILIO_CONTENT_SID_1H/_24H identifies. Editing text in this app cannot
-- change what gets sent, so no such column exists (see Addendum 10, point 2).
-- ---------------------------------------------------------------------------
alter table app_settings add column whatsapp_reminders_enabled boolean not null default true;

-- ---------------------------------------------------------------------------
-- whatsapp_reminders: one row per scheduled send
-- ---------------------------------------------------------------------------
create type whatsapp_reminder_kind as enum ('1h', '24h');
create type whatsapp_reminder_status as enum ('pending', 'sent', 'failed', 'cancelled');

create table whatsapp_reminders (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references visits(id) on delete restrict,
  patient_id uuid not null references patients(id) on delete restrict,
  kind whatsapp_reminder_kind not null,
  status whatsapp_reminder_status not null default 'pending',
  scheduled_for timestamptz not null,
  sent_at timestamptz,
  error_message text,
  created_at timestamptz not null default now(),
  unique (visit_id, kind)
);
create index idx_whatsapp_reminders_due on whatsapp_reminders(scheduled_for) where status = 'pending';

alter table whatsapp_reminders enable row level security;

create policy whatsapp_reminders_select_admin on whatsapp_reminders
  for select to authenticated
  using (current_profile_role() = 'admin');

-- No insert/update/delete policy for any client role — rows are written only
-- by dispense_visit (security definer) and the Edge Function's service-role
-- client, never directly by an authenticated session.

revoke all on whatsapp_reminders from anon;

-- ---------------------------------------------------------------------------
-- dispense_visit: accept p_discount_percent, apply it to medicine_total only,
-- and schedule the two WhatsApp reminders once the visit is dispensed.
-- ---------------------------------------------------------------------------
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
begin
  if current_profile_role() not in ('pharmacy', 'admin') then raise exception 'FORBIDDEN: only pharmacy/admin may dispense.'; end if;
  if p_discount_percent < 0 or p_discount_percent > 100 then
    raise exception 'VALIDATION_ERROR: discount must be between 0 and 100.';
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

  perform write_audit_log(auth.uid(), 'visit_dispensed', 'visit', p_visit_id::text, jsonb_build_object('billId', v_bill_id));

  if exists (select 1 from jsonb_array_elements(p_added_lines)) then
    perform write_audit_log(auth.uid(), 'pharmacy_medicines_added', 'visit', p_visit_id::text, jsonb_build_object('billId', v_bill_id, 'addedLines', p_added_lines));
  end if;

  -- Schedule the two WhatsApp follow-up reminders — BOTH measured from
  -- dispensed_at (v_now): reminder 1 at +1h, reminder 2 at +24h. Only
  -- inserted when the clinic hasn't disabled them. Nothing here actually
  -- sends anything; a pg_cron job + Edge Function (see
  -- supabase/functions/send-whatsapp-reminders) polls for due, pending rows
  -- and sends through Twilio using the Meta-approved content templates.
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

-- Drop the old 3-arg overload — callers must now pass p_discount_percent
-- (the TS adapter always does, defaulting to 0), so only one signature should exist.
drop function if exists dispense_visit(uuid, jsonb, jsonb);

-- ---------------------------------------------------------------------------
-- update_settings: accept the WhatsApp reminders on/off toggle only — no
-- wording parameters, since wording is not admin-editable (see above).
-- ---------------------------------------------------------------------------
create or replace function update_settings(
  p_clinic_name text,
  p_clinic_address text,
  p_clinic_phone text,
  p_default_consultation_fee numeric,
  p_receipt_footer text,
  p_whatsapp_reminders_enabled boolean default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may update settings.'; end if;

  update app_settings set
    clinic_name = coalesce(p_clinic_name, clinic_name),
    clinic_address = coalesce(p_clinic_address, clinic_address),
    clinic_phone = coalesce(p_clinic_phone, clinic_phone),
    default_consultation_fee = coalesce(p_default_consultation_fee, default_consultation_fee),
    receipt_footer = coalesce(p_receipt_footer, receipt_footer),
    whatsapp_reminders_enabled = coalesce(p_whatsapp_reminders_enabled, whatsapp_reminders_enabled)
  where id = 1;

  perform write_audit_log(auth.uid(), 'settings_updated', 'settings', 'singleton', null);
end;
$$;

revoke execute on function update_settings(text, text, text, numeric, text, boolean) from public, anon;
grant execute on function update_settings(text, text, text, numeric, text, boolean) to authenticated;

drop function if exists update_settings(text, text, text, numeric, text);

-- ---------------------------------------------------------------------------
-- Addendum 16, item 2: verification. Expect the first query to return
-- exactly 9 rows (id, visit_id, patient_id, kind, status, scheduled_for,
-- sent_at, error_message, created_at — migration 0016 adds two more columns
-- later, so 9 is correct only right after THIS file). Expect the second
-- query to return exactly one row (column_name = 'medicine_subtotal').
-- ---------------------------------------------------------------------------
select column_name from information_schema.columns where table_name = 'whatsapp_reminders' order by column_name;
select column_name from information_schema.columns where table_name = 'bills' and column_name = 'medicine_subtotal';
