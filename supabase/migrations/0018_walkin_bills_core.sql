-- Addendum 11: walk-in bills — a bill with NO visit, NO patient record, NO
-- doctor/reception involvement. Pharmacy (and admin) only. Everything here is
-- additive to the existing `bills`/`bill_items`/`stock_movements` tables
-- rather than a parallel schema (see migration file header comment in
-- 0019 for the reasoning) — one bill-number identity surface, one RLS set,
-- one revenue join.
--
-- Addendum 16, item 2: NOT SAFE TO RE-RUN. The `alter table bills/bill_items
-- add column ...` statements, `create sequence walkin_bill_seq`, `create
-- table bill_voids`, and the new CHECK constraints will all fail on a
-- second paste ("already exists"). `create or replace view
-- pharmacy_bill_view`, `drop policy if exists`/`create policy`, and
-- `create or replace function dispense_visit` are individually idempotent,
-- but the file as a whole is apply-once.

-- ---------------------------------------------------------------------------
-- bills: widen for walk-in. visit_id becomes nullable; a brand-new set of
-- walk-in-only columns is added rather than repurposing the existing
-- medicine_subtotal/discount_percent/discount_amount/medicine_total columns
-- (those stay strictly medicine-only/visit-only in meaning — see the
-- bills_medicine_total_matches_subtotal_minus_discount CHECK from migration
-- 0016 and pharmacy_bill_view from 0017, both of which assume that meaning).
-- consultation_fee/medicine_subtotal/discount_percent/discount_amount/
-- medicine_total become nullable and must be NULL for a walk-in row —
-- nullable-for-inapplicable is the existing convention this schema already
-- uses for visit_id itself, not a new pattern.
-- ---------------------------------------------------------------------------
alter table bills alter column visit_id drop not null;
alter table bills alter column consultation_fee drop not null;
alter table bills alter column medicine_subtotal drop not null;
alter table bills alter column discount_percent drop not null;
alter table bills alter column discount_percent drop default; -- was "default 0" (0014) — a walk-in insert that omits this column must get NULL, not 0
alter table bills alter column discount_amount drop not null;
alter table bills alter column discount_amount drop default; -- was "default 0" (0014) — same reasoning
alter table bills alter column medicine_total drop not null;

create sequence walkin_bill_seq start 1;

alter table bills add column bill_type text not null default 'visit' check (bill_type in ('visit', 'walkin'));
alter table bills add column walkin_bill_code text unique;
alter table bills add column customer_name text;
alter table bills add column customer_phone text; -- normalized, digit-only, see normalize_pk_phone() — same convention as patients.phone
alter table bills add column customer_phone_display text; -- as entered, same convention as patients.phone_display
alter table bills add column idempotency_key uuid unique;
alter table bills add column status text not null default 'active' check (status in ('active', 'voided'));
-- walkin_subtotal/walkin_discount_amount/walkin_total: a walk-in bill's own
-- line-items total before/after discount, covering ALL line kinds (stock +
-- test + service) — deliberately NOT named medicine_subtotal/medicine_total,
-- since those names are reserved for "medicine lines only" per the CHECK/view
-- referenced above, and a walk-in bill may have zero stock lines at all.
alter table bills add column walkin_subtotal numeric;
alter table bills add column walkin_discount_percent numeric;
alter table bills add column walkin_discount_amount numeric;
alter table bills add column walkin_total numeric;

-- Every existing row is bill_type='visit' with visit_id already not null and
-- customer_name/walkin_bill_code already null, so this CHECK validates clean
-- against existing data with no pre-check query needed (unlike the
-- patients_phone_canonical_format CHECK in migration 0017, which did need one
-- because patients rows could already violate it).
alter table bills add constraint bills_type_shape check (
  (bill_type = 'visit'
    and visit_id is not null
    and customer_name is null and walkin_bill_code is null
    and walkin_subtotal is null and walkin_discount_amount is null and walkin_total is null)
  or
  (bill_type = 'walkin'
    and visit_id is null
    and walkin_bill_code is not null
    and customer_name is not null and length(trim(customer_name)) between 1 and 100
    and walkin_subtotal is not null and walkin_discount_amount is not null and walkin_total is not null
    and consultation_fee is null and medicine_subtotal is null and discount_percent is null
    and discount_amount is null and medicine_total is null)
);

-- bills_select (0017) currently excludes pharmacy entirely (pharmacy reads
-- visit bills only through pharmacy_bill_view). Walk-in bills have no
-- medical-visit privacy concern — pharmacy legitimately creates and must read
-- them directly — so bills_select is narrowed/widened by bill_type: admin
-- sees everything; receptionist sees visit bills only (never walk-in, per
-- Addendum 11's explicit "doctor/reception zero rows" requirement); pharmacy
-- sees walk-in bills only (never visit bills, which stay view-only for it).
drop policy if exists bills_select on bills;
create policy bills_select on bills
  for select
  using (
    current_profile_role() = 'admin'
    or (current_profile_role() = 'receptionist' and bill_type = 'visit')
    or (current_profile_role() = 'pharmacy' and bill_type = 'walkin')
  );

-- Addendum 15, item 1 — CONFIRMED REGRESSION FIX: the original version of
-- this policy (see git history / prior migration content) gave pharmacy a
-- branch of `exists (select 1 from bills b where ... b.bill_type = 'walkin')`.
-- That subquery against `bills` is evaluated under the QUERYING ROLE's own
-- RLS visibility of `bills` (the same "subquery against another RLS-
-- protected table" trap fixed for visit_medicines/is_pharmacy_visible_visit
-- in migration 0017) — and bills_select above restricts pharmacy to
-- bill_type='walkin' rows only, so that subquery always evaluated to false
-- for a VISIT bill, leaving pharmacy with ZERO rows from bill_items for
-- ordinary visit-bill medicine lines. Pharmacy's own thermal receipt (which
-- reads bill_items for a visit bill after dispense_visit) was broken by this.
--
-- Fix: pharmacy gets a DIRECT role check with NO subquery against bills at
-- all — pharmacy legitimately needs every bill_items row regardless of
-- bill_type (it dispenses visit bills AND creates walk-in bills), exactly
-- like 0017's original (pre-0018) version of this same policy did. Only
-- reception's branch uses a subquery, and that's safe specifically because
-- bills_select grants reception full, unconditional visibility of
-- bill_type='visit' rows — the subquery can never silently go to zero for
-- reception the way it did for pharmacy.
drop policy if exists bill_items_select on bill_items;
create policy bill_items_select on bill_items
  for select
  using (
    current_profile_role() = 'admin'
    or current_profile_role() = 'pharmacy'
    or (current_profile_role() = 'receptionist' and exists (
      select 1 from bills b where b.id = bill_items.bill_id and b.bill_type = 'visit'
    ))
  );

-- Addendum 15, item 2 — CONFIRMED REGRESSION FIX: pharmacy_bill_view
-- (migration 0017) was defined BEFORE bill_type existed (that column is
-- added above, in this migration), so its original definition has no
-- bill_type filter at all and could return a walk-in bill row if pharmacy
-- ever queried it by a walk-in bill's id — a leak of a walk-in-shaped row
-- through a view that's conceptually "the visit-bill-for-pharmacy view".
-- Since 0017 runs before 0018 in migration order, the filter cannot be added
-- to 0017's own definition (bill_type doesn't exist yet at that point in
-- migration history) — it must be redefined here, now that the column
-- exists. Same shape as 0017's original (same columns, security_barrier,
-- owner postgres, revoke/grant), plus `and b.bill_type = 'visit'`.
drop view if exists pharmacy_bill_view;
create view pharmacy_bill_view with (security_invoker = false, security_barrier = true) as
  select b.id, b.bill_number, b.visit_id, b.medicine_subtotal, b.discount_percent, b.discount_amount, b.medicine_total, b.created_at
  from bills b
  where current_profile_role() in ('pharmacy', 'admin')
    and b.bill_type = 'visit';
alter view pharmacy_bill_view owner to postgres;
revoke all on pharmacy_bill_view from anon, public;
grant select on pharmacy_bill_view to authenticated;

-- ---------------------------------------------------------------------------
-- bill_items: relax medicine_id, add kind + test_id + line_name (snapshot).
-- service_id -> walkin_services is added in migration 0020 once that table
-- exists (deferred FK, same dependency-ordering reasoning as every other
-- "catalog referenced by a line" relationship in this schema).
-- ---------------------------------------------------------------------------
alter table bill_items alter column medicine_id drop not null;
-- Addendum 16, item 1: confirmed 'walkin' is NOT cast/used anywhere else in
-- THIS file — it's only written later, inside create_walkin_bill's function
-- body (migrations 0019/0020), which is a deferred reference safe on any
-- Postgres version (see the identical note on 0016's 'sending' addition for
-- why a function body reference differs from an immediate DDL-time cast).
-- Nothing to split here.
alter type bill_item_source add value if not exists 'walkin';
alter table bill_items add column kind text not null default 'stock' check (kind in ('stock', 'test', 'service'));
alter table bill_items add column test_id uuid references tests(id);
alter table bill_items add column line_name text;

-- Backfill line_name for every existing row (medicine-sourced) before making
-- it NOT NULL, same precedent as 0017's patients_phone_canonical_format
-- backfill-before-CHECK pattern.
update bill_items set line_name = (select name from medicines where medicines.id = bill_items.medicine_id) where line_name is null;
alter table bill_items alter column line_name set not null;

alter table bill_items add constraint bill_items_kind_shape check (
  (kind = 'stock' and medicine_id is not null and test_id is null)
  or
  (kind = 'test' and test_id is not null and medicine_id is null)
  or
  (kind = 'service' and medicine_id is null and test_id is null)
);

-- dispense_visit (0016) inserts bill_items without line_name, which is now
-- NOT NULL — fix its insert to populate line_name (medicine name, same value
-- the backfill above used) and the new kind='stock' default explicitly.
-- Everything else is byte-identical to 0016's version.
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
      insert into bill_items (bill_id, kind, medicine_id, line_name, quantity_base_units, price_per_unit, line_total, source)
      values (
        v_bill_id, 'stock', v_med_id, v_medicine.name, (v_aggregated->(v_med_id::text))::numeric, v_medicine.price_per_unit,
        round((v_aggregated->(v_med_id::text))::numeric * v_medicine.price_per_unit, 2),
        (v_sources->>(v_med_id::text))::bill_item_source
      );
    end loop;
  end if;

  update visits set status = 'dispensed', dispensed_at = v_now where id = p_visit_id;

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
-- stock_movements: link a walk-in sale/void-reversal to its bill. visit_id is
-- already nullable (migration 0002) — only a new bill_id is needed.
-- ---------------------------------------------------------------------------
alter table stock_movements add column bill_id uuid references bills(id);

-- ---------------------------------------------------------------------------
-- bill_voids: append-only void record. unique(bill_id) is the actual
-- "can only happen once" enforcement (BILL_ALREADY_VOIDED, raised by
-- void_walkin_bill in migration 0019, is a friendly pre-check on top of it).
-- ---------------------------------------------------------------------------
create table bill_voids (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null unique references bills(id) on delete restrict,
  reason text not null check (length(trim(reason)) >= 5),
  voided_by uuid not null references profiles(id),
  voided_at timestamptz not null default now()
);

alter table bill_voids enable row level security;

-- Pharmacy can see its own walk-in bills' void marker too (the addendum says
-- a voided bill "stays visible marked VOIDED" to whoever can see bills at
-- all) — admin and pharmacy, same roles as bills_select's walkin branch.
create policy bill_voids_select on bill_voids
  for select
  using (current_profile_role() in ('pharmacy', 'admin'));

-- bill_voids is a table created after migration 0011's one-time blanket grant
-- to authenticated — that grant does NOT retroactively apply to new tables
-- (this exact bug class was found and fixed for whatsapp_reminders in
-- migration 0016; granting SELECT explicitly here up front avoids repeating it).
revoke insert, update, delete on bill_voids from authenticated;
grant select on bill_voids to authenticated;

-- ---------------------------------------------------------------------------
-- Addendum 16, item 2: verification. Expect exactly 1 row (walkin_bill_code)
-- from the first query. Expect exactly 1 row from the second (bill_voids
-- exists). Expect exactly 1 row from the third (pharmacy_bill_view exists).
-- ---------------------------------------------------------------------------
select column_name from information_schema.columns where table_name = 'bills' and column_name = 'walkin_bill_code';
select table_name from information_schema.tables where table_name = 'bill_voids';
select table_name from information_schema.views where table_name = 'pharmacy_bill_view';
