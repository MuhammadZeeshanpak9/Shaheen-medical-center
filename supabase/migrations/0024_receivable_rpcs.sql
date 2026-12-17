-- Addendum 17, Part A2 + A4: billing-time ledger writes, get_balance,
-- receive_pending_payment, write_off_pending.
--
-- SAFE TO RE-RUN: every statement in this file is DROP FUNCTION (exact
-- signature) followed by CREATE FUNCTION, then explicit REVOKE/GRANT — a
-- second paste reproduces the same end state.
--
-- Design decisions (see Addendum 17 final report for the full list):
--  - finalize_charges's default-null p_amount_received resolves to "full
--    amount received" on the FIRST finalize: a 'due' entry for the full
--    charges total, and a 'payment' entry equal to it, leaving balance = 0.
--  - finalize_charges is idempotent: calling it again with NO reopen in
--    between is a complete no-op (no ledger entries at all, no revision
--    bump) — the early-return branch below never writes anything.
--  - Addendum 20, item 2 FIX: a RE-finalize (after reopen_charges cleared
--    charges_finalized_at) used to write a FRESH full 'due' + fresh 'payment'
--    for the whole revised total, double-counting whatever was already
--    recorded from the first finalize. Fixed: the ledger must always reflect
--    the visit's CURRENT total exactly once. On a re-finalize we compare the
--    revised total against the sum of 'due' entries already written for
--    this visit (scope charges, this visit_id):
--      - revised > already-due: write a 'due' entry for the DELTA only.
--      - revised < already-due (a reduction): write a 'writeoff' for the
--        reduction, note 'charges revised' — but ONLY if the current
--        charges-scope balance covers it; otherwise raise VALIDATION_ERROR
--        ("The revised total is lower than the amount already paid; ask the
--        admin to handle the refund") and change nothing.
--      - revised == already-due: no due/writeoff adjustment at all.
--    On a re-finalize, p_amount_received means the ADDITIONAL amount
--    received NOW (not a new running total). Default null = the full
--    outstanding delta (never negative — if the revised total is a
--    reduction, there is nothing new to collect regardless of what the
--    caller passed, so p_amount_received is ignored on that branch).
--  - Addendum 20b FIX 1 (double write-off): v_due_already must be NET of this
--    visit's own prior 'writeoff' rows, not just the sum of its 'due' rows.
--    Otherwise a re-finalize at an already-reduced total recomputes the same
--    negative delta again and writes a SECOND write-off for the same
--    reduction. write_off_pending (the admin-only standalone RPC, below)
--    deliberately never sets visit_id on the rows it writes — an admin's
--    general write-off against a patient's overall charges balance must
--    never be mistaken for this function's own revision-driven "charges
--    revised" adjustment, and must never pollute this visit-scoped
--    v_due_already computation (which filters strictly on visit_id =
--    p_visit_id). Keep it that way.
--  - Addendum 20b FIX 2 (reduction bound): a reduction must never exceed the
--    LESSER of (a) the patient's overall charges-scope balance, and (b) this
--    visit's own unpaid amount (this visit's net due minus this visit's own
--    'payment' rows). (a) alone wrongly let a reduction on visit A succeed
--    using unpaid balance that actually belonged to a DIFFERENT visit B for
--    the same patient. (b) alone would be wrong too: receive_pending_payment
--    records payments against a patient's scope balance in general, with NO
--    visit_id at all — so a payment legitimately covering this visit could
--    look, from this visit's own 'payment' rows alone, like it was never
--    paid. Both bounds are necessary; take the minimum.
--  - get_balance: a doctor caller gets FORBIDDEN outright ("doctor gets
--    nothing about money at all" is read literally, not as "sees zeros").
--  - receive_pending_payment / write_off_pending identity params mirror
--    get_balance's: p_patient_id uuid default null, p_customer_phone text
--    default null, exactly one required.
--  - void_walkin_bill (signature unchanged) now auto-writes-off any
--    outstanding walkin-scope balance for the voided bill's phone, since a
--    voided bill can never be paid against again — otherwise get_balance
--    would report a phantom receivable forever with no way to settle it.

-- ---------------------------------------------------------------------------
-- finalize_charges: add p_amount_received. Drop the old 1-arg overload
-- explicitly per Addendum 17's instruction (do not rely on CREATE OR REPLACE
-- alone when the parameter list's arity changes).
-- ---------------------------------------------------------------------------
drop function if exists finalize_charges(uuid);

create or replace function finalize_charges(p_visit_id uuid, p_amount_received numeric default null)
returns table (receipt_number text, receipt_revision int)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
  v_missing_amount int;
  v_has_consultation boolean;
  v_previous_total numeric;
  v_new_revision int;
  v_new_receipt text;
  v_total numeric;
  v_received numeric;
  v_is_refinalize boolean;
  v_due_already numeric;
  v_delta numeric;
  v_current_balance numeric;
begin
  if current_profile_role() not in ('receptionist', 'admin') then
    raise exception 'FORBIDDEN: only reception/admin may finalize charges.';
  end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_visit.status <> 'prescribed' then
    raise exception 'INVALID_TRANSITION: only a prescribed visit''s charges can be finalized.';
  end if;

  -- Idempotent: calling again with no reopen in between is a complete no-op
  -- (no ledger entries written on this path, per the comment above).
  if v_visit.charges_finalized_at is not null then
    return query select v_visit.receipt_number, v_visit.receipt_revision;
    return;
  end if;

  select exists (select 1 from visit_charges where visit_id = p_visit_id and line_type = 'consultation') into v_has_consultation;
  if not v_has_consultation then raise exception 'VALIDATION_ERROR: the consultation line is missing.'; end if;

  select count(*) into v_missing_amount from visit_charges where visit_id = p_visit_id and amount is null;
  if v_missing_amount > 0 then raise exception 'VALIDATION_ERROR: every charge line needs an amount before finalizing.'; end if;

  select coalesce(sum(amount), 0) into v_previous_total from visit_charges where visit_id = p_visit_id;
  v_total := v_previous_total;

  -- A re-finalize is any finalize that isn't the visit's first (receipt_number
  -- already assigned from a prior finalize, then cleared-for-reopen and now
  -- being finalized again).
  v_is_refinalize := v_visit.receipt_number is not null;

  -- Addendum 20b, fix 1: net of this visit's own prior write-offs (see
  -- header comment) — write_off_pending never sets visit_id, so it can never
  -- leak into this figure.
  select coalesce(sum(amount) filter (where entry_type = 'due'), 0)
       - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
    into v_due_already
    from receivable_entries where scope = 'charges' and visit_id = p_visit_id;

  if v_is_refinalize then
    v_delta := round(v_total - v_due_already, 2);
    if v_delta < 0 then
      -- Addendum 20b, fix 2: the reduction is bounded by the LESSER of the
      -- patient's overall charges balance and this visit's own unpaid
      -- amount (this visit's net due minus this visit's own payments) — see
      -- header comment for why both bounds are necessary.
      select coalesce(sum(amount) filter (where entry_type = 'due'), 0)
           - coalesce(sum(amount) filter (where entry_type = 'payment'), 0)
           - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
        into v_current_balance
        from receivable_entries where scope = 'charges' and patient_id = v_visit.patient_id;

      declare
        v_visit_payments numeric;
        v_visit_unpaid numeric;
        v_allowed_reduction numeric;
      begin
        select coalesce(sum(amount), 0) into v_visit_payments
          from receivable_entries where scope = 'charges' and visit_id = p_visit_id and entry_type = 'payment';
        v_visit_unpaid := v_due_already - v_visit_payments;
        v_allowed_reduction := least(v_current_balance, v_visit_unpaid);
        if v_allowed_reduction < abs(v_delta) then
          raise exception 'VALIDATION_ERROR: The revised total is lower than the amount already paid; ask the admin to handle the refund.';
        end if;
      end;
      -- Nothing new to collect on a reduction, regardless of what was passed.
      v_received := 0;
    else
      -- Addendum 20, item 2: on a re-finalize, p_amount_received is the
      -- ADDITIONAL amount received now; default null = the full outstanding
      -- delta (never negative).
      v_received := coalesce(p_amount_received, v_delta);
      if v_received < 0 or v_received > v_delta or v_received <> round(v_received, 2) then
        raise exception 'VALIDATION_ERROR: amount received must be a number with at most 2 decimals, between 0 and the outstanding delta (%).', v_delta;
      end if;
    end if;
  else
    -- First finalize: default null = full amount received, unchanged.
    v_received := coalesce(p_amount_received, v_total);
    if v_received < 0 or v_received > v_total or v_received <> round(v_received, 2) then
      raise exception 'VALIDATION_ERROR: amount received must be a number with at most 2 decimals, between 0 and the total (%).', v_total;
    end if;
    v_delta := v_total;
  end if;

  if v_visit.receipt_number is null then
    v_new_receipt := 'R-' || lpad(nextval('receipt_number_seq')::text, 6, '0');
    v_new_revision := 1;
  else
    v_new_receipt := v_visit.receipt_number;
    v_new_revision := coalesce(v_visit.receipt_revision, 1) + 1;
  end if;

  update visits set
    charges_finalized_at = now(),
    charges_finalized_by = auth.uid(),
    receipt_number = v_new_receipt,
    receipt_revision = v_new_revision
  where id = p_visit_id;

  if v_is_refinalize and v_delta < 0 then
    insert into receivable_entries (scope, patient_id, visit_id, bill_id, entry_type, amount, note, created_by)
    values ('charges', v_visit.patient_id, p_visit_id, null, 'writeoff', abs(v_delta), 'charges revised', auth.uid());
  elsif v_delta > 0 then
    insert into receivable_entries (scope, patient_id, visit_id, bill_id, entry_type, amount, created_by)
    values ('charges', v_visit.patient_id, p_visit_id, null, 'due', v_delta, auth.uid());
  end if;
  if v_received > 0 then
    insert into receivable_entries (scope, patient_id, visit_id, bill_id, entry_type, amount, created_by)
    values ('charges', v_visit.patient_id, p_visit_id, null, 'payment', v_received, auth.uid());
  end if;

  perform write_audit_log(auth.uid(), 'charges_finalized', 'visit', p_visit_id::text,
    jsonb_build_object('revision', v_new_revision, 'previousTotal', v_previous_total, 'amountReceived', v_received, 'isRefinalize', v_is_refinalize, 'delta', v_delta));

  return query select v_new_receipt, v_new_revision;
end;
$$;

revoke execute on function finalize_charges(uuid, numeric) from public, anon;
grant execute on function finalize_charges(uuid, numeric) to authenticated;

-- ---------------------------------------------------------------------------
-- dispense_visit: add p_amount_received (trailing optional param). Drop the
-- old 4-arg overload explicitly.
-- ---------------------------------------------------------------------------
drop function if exists dispense_visit(uuid, jsonb, jsonb, numeric);

create or replace function dispense_visit(
  p_visit_id uuid,
  p_lines jsonb,
  p_added_lines jsonb default '[]'::jsonb,
  p_discount_percent numeric default 0,
  p_amount_received numeric default null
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
  v_received numeric;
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

  -- Addendum 17, A2b: default null = full medicine total AFTER discount.
  v_received := coalesce(p_amount_received, v_medicine_total);
  if v_received < 0 or v_received > v_medicine_total or v_received <> round(v_received, 2) then
    raise exception 'VALIDATION_ERROR: amount received must be a number with at most 2 decimals, between 0 and the medicine total (%).', v_medicine_total;
  end if;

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

  if v_medicine_total > 0 then
    insert into receivable_entries (scope, patient_id, visit_id, bill_id, entry_type, amount, created_by)
    values ('medicine', v_visit.patient_id, p_visit_id, v_bill_id, 'due', v_medicine_total, auth.uid());
  end if;
  if v_received > 0 then
    insert into receivable_entries (scope, patient_id, visit_id, bill_id, entry_type, amount, created_by)
    values ('medicine', v_visit.patient_id, p_visit_id, v_bill_id, 'payment', v_received, auth.uid());
  end if;

  perform write_audit_log(auth.uid(), 'visit_dispensed', 'visit', p_visit_id::text, jsonb_build_object(
    'billId', v_bill_id,
    'medicineSubtotal', v_medicine_subtotal,
    'discountPercent', p_discount_percent,
    'discountAmount', v_discount_amount,
    'medicineTotal', v_medicine_total,
    'amountReceived', v_received,
    'pending', v_medicine_total - v_received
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

revoke execute on function dispense_visit(uuid, jsonb, jsonb, numeric, numeric) from public, anon;
grant execute on function dispense_visit(uuid, jsonb, jsonb, numeric, numeric) to authenticated;

-- ---------------------------------------------------------------------------
-- create_walkin_bill: add p_amount_received (trailing optional param). Drop
-- the old 5-arg overload explicitly.
-- ---------------------------------------------------------------------------
drop function if exists create_walkin_bill(text, text, numeric, uuid, jsonb);

create or replace function create_walkin_bill(
  p_customer_name text,
  p_customer_phone text,
  p_discount_percent numeric,
  p_idempotency_key uuid,
  p_lines jsonb,
  p_amount_received numeric default null
)
returns table (bill_id uuid, walkin_bill_code text, walkin_total numeric, grand_total numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing record;
  v_line jsonb;
  v_lines_count int;
  v_kind text;
  v_medicine medicines;
  v_test tests;
  v_customer_phone_norm text;
  v_max_discount numeric;
  v_aggregated_qty jsonb := '{}'::jsonb;
  v_med_ids uuid[];
  v_med_id uuid;
  v_walkin_subtotal numeric := 0;
  v_discount_amount numeric;
  v_walkin_total numeric;
  v_bill_code text;
  v_bill_id uuid;
  v_line_name text;
  v_line_qty numeric;
  v_line_unit_price numeric;
  v_line_total numeric;
  v_service_id uuid;
  v_service walkin_services;
  v_test_price_override numeric;
  v_test_overrides jsonb := '[]'::jsonb;
  v_line_count int;
  v_received numeric;
begin
  if current_profile_role() not in ('pharmacy', 'admin') then
    raise exception 'FORBIDDEN: only pharmacy/admin may create a walk-in bill.';
  end if;

  if p_idempotency_key is null then
    raise exception 'VALIDATION_ERROR: idempotency key is required.';
  end if;

  select b.id, b.walkin_bill_code, b.walkin_total, b.grand_total into v_existing from bills b where b.idempotency_key = p_idempotency_key;
  if found then
    return query select v_existing.id, v_existing.walkin_bill_code, v_existing.walkin_total, v_existing.grand_total;
    return;
  end if;

  if trim(coalesce(p_customer_name, '')) = '' or length(trim(p_customer_name)) > 100 then
    raise exception 'VALIDATION_ERROR: customer name must be 1-100 characters.';
  end if;

  v_customer_phone_norm := null;
  if p_customer_phone is not null and trim(p_customer_phone) <> '' then
    v_customer_phone_norm := normalize_pk_phone(p_customer_phone);
    if v_customer_phone_norm is null then
      raise exception 'VALIDATION_ERROR: customer phone is not a valid Pakistani number.';
    end if;
  end if;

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

  select count(*) into v_lines_count from jsonb_array_elements(p_lines);
  if v_lines_count = 0 then raise exception 'VALIDATION_ERROR: at least one line is required.'; end if;
  if v_lines_count > 30 then raise exception 'VALIDATION_ERROR: a walk-in bill cannot have more than 30 lines.'; end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_kind := v_line->>'kind';
    v_line_qty := (v_line->>'quantity')::numeric;
    if v_line_qty is null or v_line_qty <= 0 or v_line_qty <> trunc(v_line_qty) then
      raise exception 'VALIDATION_ERROR: quantity must be a positive integer.';
    end if;

    if v_kind = 'stock' then
      select * into v_medicine from medicines where id = (v_line->>'medicineId')::uuid;
      if v_medicine is null then raise exception 'NOT_FOUND: medicine not found.'; end if;
      if not v_medicine.is_active then raise exception 'VALIDATION_ERROR: medicine is not active.'; end if;

      declare
        v_base_units numeric := case when (v_line->>'isPack')::boolean then v_line_qty * v_medicine.units_per_pack else v_line_qty end;
      begin
        v_aggregated_qty := jsonb_set(
          v_aggregated_qty,
          array[v_medicine.id::text],
          to_jsonb(coalesce((v_aggregated_qty->(v_medicine.id::text))::numeric, 0) + v_base_units)
        );
      end;
    elsif v_kind = 'test' then
      select * into v_test from tests where id = (v_line->>'testId')::uuid;
      if v_test is null then raise exception 'NOT_FOUND: test not found.'; end if;
      if not v_test.is_active then raise exception 'VALIDATION_ERROR: test is not active.'; end if;

      if jsonb_typeof(v_line->'unitPrice') = 'number' then
        v_test_price_override := (v_line->>'unitPrice')::numeric;
        if v_test_price_override < 0 or v_test_price_override <> round(v_test_price_override, 2) then
          raise exception 'VALIDATION_ERROR: unit price must be a non-negative number with at most 2 decimals.';
        end if;
      elsif v_line ? 'unitPrice' and jsonb_typeof(v_line->'unitPrice') not in ('null') then
        raise exception 'VALIDATION_ERROR: unit price must be a non-negative integer.';
      elsif v_test.price_per_test is null then
        raise exception 'VALIDATION_ERROR: This test has no price set. Ask the admin to set it, or enter a price.';
      end if;
    elsif v_kind = 'service' then
      v_service_id := nullif(v_line->>'serviceId', '')::uuid;
      if v_service_id is not null then
        select * into v_service from walkin_services where id = v_service_id;
        if v_service is null then raise exception 'NOT_FOUND: service not found.'; end if;
        if not v_service.is_active then raise exception 'VALIDATION_ERROR: service is not active.'; end if;
      else
        if trim(coalesce(v_line->>'lineName', '')) = '' then
          raise exception 'VALIDATION_ERROR: a custom service line needs a name.';
        end if;
        if length(trim(v_line->>'lineName')) > 100 then
          raise exception 'VALIDATION_ERROR: a line name cannot exceed 100 characters.';
        end if;
      end if;
      v_line_unit_price := (v_line->>'unitPrice')::numeric;
      if v_line_unit_price is null or v_line_unit_price < 0 or v_line_unit_price <> round(v_line_unit_price, 2) then
        raise exception 'VALIDATION_ERROR: unit price must be a non-negative number with at most 2 decimals.';
      end if;
    else
      raise exception 'VALIDATION_ERROR: unknown line kind.';
    end if;
  end loop;

  select array_agg(key::uuid order by key) into v_med_ids from jsonb_object_keys(v_aggregated_qty) as key;
  if v_med_ids is not null then
    for v_med_id in select unnest(v_med_ids) loop
      select * into v_medicine from medicines where id = v_med_id for update;
      if v_medicine.stock_on_hand < (v_aggregated_qty->(v_med_id::text))::numeric then
        raise exception 'INSUFFICIENT_STOCK: insufficient stock for % (available %, requested %).',
          v_medicine.name, v_medicine.stock_on_hand, (v_aggregated_qty->(v_med_id::text))::numeric;
      end if;
    end loop;
  end if;

  v_bill_code := 'W-' || lpad(nextval('walkin_bill_seq')::text, 6, '0');

  begin
    insert into bills (
      bill_type, visit_id, walkin_bill_code, customer_name, customer_phone, customer_phone_display,
      idempotency_key, status, walkin_subtotal, walkin_discount_percent, walkin_discount_amount, walkin_total, grand_total,
      bill_number
    )
    values (
      'walkin', null, v_bill_code, trim(p_customer_name), v_customer_phone_norm, nullif(trim(coalesce(p_customer_phone, '')), ''),
      p_idempotency_key, 'active', 0, p_discount_percent, 0, 0, 0,
      nextval('bill_number_seq')
    )
    returning id into v_bill_id;
  exception
    when unique_violation then
      select b.id, b.walkin_bill_code, b.walkin_total, b.grand_total into v_existing from bills b where b.idempotency_key = p_idempotency_key;
      if found then
        return query select v_existing.id, v_existing.walkin_bill_code, v_existing.walkin_total, v_existing.grand_total;
        return;
      end if;
      raise;
  end;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_kind := v_line->>'kind';
    v_line_qty := (v_line->>'quantity')::numeric;

    if v_kind = 'stock' then
      select * into v_medicine from medicines where id = (v_line->>'medicineId')::uuid;
      declare
        v_base_units numeric := case when (v_line->>'isPack')::boolean then v_line_qty * v_medicine.units_per_pack else v_line_qty end;
      begin
        v_line_total := round(v_base_units * v_medicine.price_per_unit, 2);
        insert into bill_items (bill_id, kind, medicine_id, line_name, quantity_base_units, price_per_unit, line_total, source)
        values (v_bill_id, 'stock', v_medicine.id, v_medicine.name, v_base_units, v_medicine.price_per_unit, v_line_total, 'walkin');
        v_walkin_subtotal := v_walkin_subtotal + v_line_total;
      end;
    elsif v_kind = 'test' then
      select * into v_test from tests where id = (v_line->>'testId')::uuid;

      if jsonb_typeof(v_line->'unitPrice') = 'number' then
        v_line_unit_price := (v_line->>'unitPrice')::numeric;
        if v_test.price_per_test is distinct from v_line_unit_price then
          v_test_overrides := v_test_overrides || jsonb_build_object(
            'testId', v_test.id, 'testName', v_test.name,
            'masterPrice', v_test.price_per_test, 'enteredPrice', v_line_unit_price
          );
        end if;
      else
        v_line_unit_price := v_test.price_per_test;
      end if;

      v_line_total := round(v_line_qty * v_line_unit_price, 2);
      insert into bill_items (bill_id, kind, test_id, line_name, quantity_base_units, price_per_unit, line_total, source)
      values (v_bill_id, 'test', v_test.id, v_test.name, v_line_qty, v_line_unit_price, v_line_total, 'walkin');
      v_walkin_subtotal := v_walkin_subtotal + v_line_total;
    elsif v_kind = 'service' then
      v_service_id := nullif(v_line->>'serviceId', '')::uuid;
      v_line_unit_price := (v_line->>'unitPrice')::numeric;
      if v_service_id is not null then
        select * into v_service from walkin_services where id = v_service_id;
        v_line_name := v_service.name;
      else
        v_line_name := trim(v_line->>'lineName');
      end if;
      v_line_total := round(v_line_qty * v_line_unit_price, 2);
      insert into bill_items (bill_id, kind, service_id, line_name, quantity_base_units, price_per_unit, line_total, source)
      values (v_bill_id, 'service', v_service_id, v_line_name, v_line_qty, v_line_unit_price, v_line_total, 'walkin');
      v_walkin_subtotal := v_walkin_subtotal + v_line_total;
    end if;
  end loop;

  if v_med_ids is not null then
    for v_med_id in select unnest(v_med_ids) loop
      perform set_config('app.allow_stock_write', 'true', true);
      update medicines set stock_on_hand = stock_on_hand - (v_aggregated_qty->(v_med_id::text))::numeric where id = v_med_id;
      perform set_config('app.allow_stock_write', 'false', true);

      insert into stock_movements (medicine_id, movement_type, quantity, actor_id, bill_id)
      values (v_med_id, 'sale', -(v_aggregated_qty->(v_med_id::text))::numeric, auth.uid(), v_bill_id);
    end loop;
  end if;

  v_discount_amount := round(v_walkin_subtotal * (p_discount_percent / 100), 2);
  v_walkin_total := round(v_walkin_subtotal - v_discount_amount, 2);

  -- Addendum 17, A2c: default null = full total after discount.
  v_received := coalesce(p_amount_received, v_walkin_total);
  if v_received < 0 or v_received > v_walkin_total or v_received <> round(v_received, 2) then
    raise exception 'VALIDATION_ERROR: amount received must be a number with at most 2 decimals, between 0 and the total (%).', v_walkin_total;
  end if;

  -- Addendum 17, A2: a pending walk-in balance (received < total) needs a
  -- traceable identity — a walk-in customer has no patient_id, only a phone.
  if v_received < v_walkin_total and v_customer_phone_norm is null then
    raise exception 'VALIDATION_ERROR: a valid phone number is required when the walk-in bill is not paid in full.';
  end if;

  update bills set
    walkin_subtotal = v_walkin_subtotal,
    walkin_discount_amount = v_discount_amount,
    walkin_total = v_walkin_total,
    grand_total = v_walkin_total
  where id = v_bill_id;

  -- A walk-in bill with no phone is only reachable when it's paid in full
  -- (the VALIDATION_ERROR above already rejects "pending without a phone"),
  -- in which case there's no balance to ever track — skip the ledger
  -- entirely rather than violating receivable_entries_identity_shape, which
  -- requires customer_phone for every 'walkin'-scope row.
  if v_customer_phone_norm is not null then
    if v_walkin_total > 0 then
      insert into receivable_entries (scope, customer_phone, customer_name, bill_id, entry_type, amount, created_by)
      values ('walkin', v_customer_phone_norm, trim(p_customer_name), v_bill_id, 'due', v_walkin_total, auth.uid());
    end if;
    if v_received > 0 then
      insert into receivable_entries (scope, customer_phone, customer_name, bill_id, entry_type, amount, created_by)
      values ('walkin', v_customer_phone_norm, trim(p_customer_name), v_bill_id, 'payment', v_received, auth.uid());
    end if;
  end if;

  select count(*) into v_line_count from jsonb_array_elements(p_lines);
  perform write_audit_log(auth.uid(), 'walkin_bill_created', 'bill', v_bill_id::text, jsonb_build_object(
    'walkinBillCode', v_bill_code,
    'customerName', trim(p_customer_name),
    'lineCount', v_line_count,
    'walkinSubtotal', v_walkin_subtotal,
    'discountPercent', p_discount_percent,
    'discountAmount', v_discount_amount,
    'total', v_walkin_total,
    'amountReceived', v_received,
    'pending', v_walkin_total - v_received,
    'testPriceOverrides', v_test_overrides
  ));

  return query select v_bill_id, v_bill_code, v_walkin_total, v_walkin_total;
end;
$$;

revoke execute on function create_walkin_bill(text, text, numeric, uuid, jsonb, numeric) from public, anon;
grant execute on function create_walkin_bill(text, text, numeric, uuid, jsonb, numeric) to authenticated;

-- ---------------------------------------------------------------------------
-- void_walkin_bill: unchanged signature, but must now also zero out any
-- ledger balance still outstanding for this bill (Addendum 17, A2c gap) — a
-- voided bill's 'due' entry would otherwise leave a phantom receivable that
-- get_balance keeps reporting forever with no way to settle it, since the
-- bill it came from no longer exists to receive payment against.
-- ---------------------------------------------------------------------------
create or replace function void_walkin_bill(p_bill_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bill bills;
  v_item record;
  v_balance numeric;
begin
  if current_profile_role() <> 'admin' then
    raise exception 'FORBIDDEN: only admin may void a walk-in bill.';
  end if;
  if trim(coalesce(p_reason, '')) = '' or length(trim(p_reason)) < 5 then
    raise exception 'VALIDATION_ERROR: a reason of at least 5 characters is required.';
  end if;

  select * into v_bill from bills where id = p_bill_id for update;
  if v_bill is null then raise exception 'NOT_FOUND: bill not found.'; end if;
  if v_bill.bill_type <> 'walkin' then
    raise exception 'VALIDATION_ERROR: only walk-in bills can be voided through this function.';
  end if;
  if v_bill.status = 'voided' or exists (select 1 from bill_voids where bill_id = p_bill_id) then
    raise exception 'BILL_ALREADY_VOIDED: this bill has already been voided.';
  end if;

  for v_item in select * from bill_items where bill_id = p_bill_id and kind = 'stock' loop
    perform set_config('app.allow_stock_write', 'true', true);
    update medicines set stock_on_hand = stock_on_hand + v_item.quantity_base_units where id = v_item.medicine_id;
    perform set_config('app.allow_stock_write', 'false', true);

    insert into stock_movements (medicine_id, movement_type, quantity, reason, actor_id, bill_id)
    values (v_item.medicine_id, 'adjustment', v_item.quantity_base_units, 'walk-in bill ' || v_bill.walkin_bill_code || ' voided: ' || p_reason, auth.uid(), p_bill_id);
  end loop;

  insert into bill_voids (bill_id, reason, voided_by) values (p_bill_id, p_reason, auth.uid());
  update bills set status = 'voided' where id = p_bill_id;

  if v_bill.customer_phone is not null then
    select
      coalesce(sum(amount) filter (where entry_type = 'due'), 0) - coalesce(sum(amount) filter (where entry_type = 'payment'), 0) - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
    into v_balance
    from receivable_entries where customer_phone = v_bill.customer_phone and scope = 'walkin';
    if v_balance > 0 then
      insert into receivable_entries (scope, customer_phone, customer_name, bill_id, entry_type, amount, note, created_by)
      values ('walkin', v_bill.customer_phone, v_bill.customer_name, p_bill_id, 'writeoff', v_balance, 'auto write-off: walk-in bill ' || v_bill.walkin_bill_code || ' voided', auth.uid());
    end if;
  end if;

  perform write_audit_log(auth.uid(), 'walkin_bill_voided', 'bill', p_bill_id::text, jsonb_build_object('reason', p_reason, 'walkinBillCode', v_bill.walkin_bill_code));
end;
$$;

revoke execute on function void_walkin_bill(uuid, text) from public, anon;
grant execute on function void_walkin_bill(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- get_balance: role-filtered per-scope balance lookup, by patient_id OR
-- customer_phone (exactly one). Returns zero rows for a scope the caller's
-- role may not see (not an error per-row) — but a doctor caller is rejected
-- outright with FORBIDDEN, since "doctor gets nothing about money at all" is
-- read literally here, not as "sees an empty/zeroed result."
-- ---------------------------------------------------------------------------
create or replace function get_balance(p_patient_id uuid default null, p_customer_phone text default null)
returns table (scope text, balance numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_phone_norm text;
  v_allowed_scopes text[];
begin
  v_role := current_profile_role();
  if v_role = 'doctor' or v_role is null then
    raise exception 'FORBIDDEN: doctors have no access to balance information.';
  end if;

  if (p_patient_id is null) = (p_customer_phone is null) then
    raise exception 'VALIDATION_ERROR: supply exactly one of patient_id or customer_phone.';
  end if;

  if v_role = 'receptionist' then
    v_allowed_scopes := array['charges', 'medicine'];
  elsif v_role = 'pharmacy' then
    v_allowed_scopes := array['medicine', 'walkin'];
  else -- admin
    v_allowed_scopes := array['charges', 'medicine', 'walkin'];
  end if;

  if p_patient_id is not null then
    -- walkin is phone-identified only; a patient_id lookup can never surface it.
    v_allowed_scopes := array(select unnest(v_allowed_scopes) except select 'walkin');
    return query
      select re.scope,
        coalesce(sum(re.amount) filter (where re.entry_type = 'due'), 0)
          - coalesce(sum(re.amount) filter (where re.entry_type = 'payment'), 0)
          - coalesce(sum(re.amount) filter (where re.entry_type = 'writeoff'), 0) as balance
      from receivable_entries re
      where re.patient_id = p_patient_id and re.scope = any(v_allowed_scopes)
      group by re.scope;
  else
    v_phone_norm := normalize_pk_phone(p_customer_phone);
    if v_phone_norm is null then
      raise exception 'VALIDATION_ERROR: customer phone is not a valid Pakistani number.';
    end if;
    if not ('walkin' = any(v_allowed_scopes)) then
      -- Caller allowed no phone-identified scope at all (reception, which
      -- only reads charges/medicine, both patient-identified) — zero rows.
      return;
    end if;
    return query
      select re.scope,
        coalesce(sum(re.amount) filter (where re.entry_type = 'due'), 0)
          - coalesce(sum(re.amount) filter (where re.entry_type = 'payment'), 0)
          - coalesce(sum(re.amount) filter (where re.entry_type = 'writeoff'), 0) as balance
      from receivable_entries re
      where re.customer_phone = v_phone_norm and re.scope = 'walkin'
      group by re.scope;
  end if;
end;
$$;

revoke execute on function get_balance(uuid, text) from public, anon;
grant execute on function get_balance(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- receive_pending_payment: idempotent (unique_violation-catch, same pattern
-- as create_walkin_bill's), rejects overpay, rejects a scope the caller's
-- role isn't allowed to RECEIVE for (stricter than get_balance's READ list —
-- reception can READ medicine balances but not RECEIVE against them).
-- ---------------------------------------------------------------------------
create or replace function receive_pending_payment(
  p_scope text,
  p_amount numeric,
  p_idempotency_key uuid,
  p_patient_id uuid default null,
  p_customer_phone text default null,
  p_note text default null
)
returns table (entry_id uuid, new_balance numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_phone_norm text;
  v_balance numeric;
  v_existing receivable_entries;
  v_entry_id uuid;
  v_bill_id uuid;
  v_visit_id uuid;
begin
  v_role := current_profile_role();

  if p_idempotency_key is null then
    raise exception 'VALIDATION_ERROR: idempotency key is required.';
  end if;

  select * into v_existing from receivable_entries where idempotency_key = p_idempotency_key;
  if found then
    select
      coalesce(sum(amount) filter (where entry_type = 'due'), 0) - coalesce(sum(amount) filter (where entry_type = 'payment'), 0) - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
    into v_balance
    from receivable_entries
    where scope = v_existing.scope
      and ((v_existing.patient_id is not null and patient_id = v_existing.patient_id) or (v_existing.customer_phone is not null and customer_phone = v_existing.customer_phone));
    return query select v_existing.id, v_balance;
    return;
  end if;

  if p_scope not in ('charges', 'medicine', 'walkin') then
    raise exception 'VALIDATION_ERROR: unknown scope.';
  end if;

  if v_role = 'receptionist' then
    if p_scope <> 'charges' then raise exception 'FORBIDDEN: reception may only receive payment for the charges scope.'; end if;
  elsif v_role = 'pharmacy' then
    if p_scope not in ('medicine', 'walkin') then raise exception 'FORBIDDEN: pharmacy may only receive payment for medicine/walkin scopes.'; end if;
  elsif v_role = 'admin' then
    null; -- admin may receive any scope
  else
    raise exception 'FORBIDDEN: this role may not receive payments.';
  end if;

  if (p_patient_id is null) = (p_customer_phone is null) then
    raise exception 'VALIDATION_ERROR: supply exactly one of patient_id or customer_phone.';
  end if;
  if p_scope = 'walkin' and p_patient_id is not null then
    raise exception 'VALIDATION_ERROR: the walkin scope is identified by phone, not patient_id.';
  end if;
  if p_scope in ('charges', 'medicine') and p_customer_phone is not null then
    raise exception 'VALIDATION_ERROR: the % scope is identified by patient_id, not phone.', p_scope;
  end if;

  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'VALIDATION_ERROR: amount must be a positive number with at most 2 decimals.';
  end if;

  if p_customer_phone is not null then
    v_phone_norm := normalize_pk_phone(p_customer_phone);
    if v_phone_norm is null then raise exception 'VALIDATION_ERROR: customer phone is not a valid Pakistani number.'; end if;
  end if;

  -- Addendum 20, item 4a: lock on scope+identity before reading the balance,
  -- so two simultaneous payments against the same identity+scope can't both
  -- read a stale balance and both succeed when only one should.
  perform pg_advisory_xact_lock(hashtext('receivable:' || p_scope || ':' || coalesce(p_patient_id::text, v_phone_norm, '')));

  if p_patient_id is not null then
    select
      coalesce(sum(amount) filter (where entry_type = 'due'), 0) - coalesce(sum(amount) filter (where entry_type = 'payment'), 0) - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
    into v_balance
    from receivable_entries where patient_id = p_patient_id and scope = p_scope;
  else
    select
      coalesce(sum(amount) filter (where entry_type = 'due'), 0) - coalesce(sum(amount) filter (where entry_type = 'payment'), 0) - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
    into v_balance
    from receivable_entries where customer_phone = v_phone_norm and scope = p_scope;
  end if;

  if p_amount > v_balance then
    raise exception 'VALIDATION_ERROR: amount % exceeds the current balance of %.', p_amount, v_balance;
  end if;

  begin
    insert into receivable_entries (scope, patient_id, customer_phone, customer_name, entry_type, amount, note, idempotency_key, created_by)
    select p_scope, p_patient_id, v_phone_norm,
      case when v_phone_norm is not null then (select customer_name from receivable_entries where customer_phone = v_phone_norm and scope = 'walkin' order by created_at desc limit 1) end,
      'payment', p_amount, p_note, p_idempotency_key, auth.uid()
    returning id into v_entry_id;
  exception
    when unique_violation then
      select * into v_existing from receivable_entries where idempotency_key = p_idempotency_key;
      select
        coalesce(sum(amount) filter (where entry_type = 'due'), 0) - coalesce(sum(amount) filter (where entry_type = 'payment'), 0) - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
      into v_balance
      from receivable_entries
      where scope = v_existing.scope
        and ((v_existing.patient_id is not null and patient_id = v_existing.patient_id) or (v_existing.customer_phone is not null and customer_phone = v_existing.customer_phone));
      return query select v_existing.id, v_balance;
      return;
  end;

  perform write_audit_log(auth.uid(), 'pending_payment_received', 'receivable_entries', v_entry_id::text,
    jsonb_build_object('scope', p_scope, 'amount', p_amount, 'patientId', p_patient_id, 'customerPhone', v_phone_norm));

  return query select v_entry_id, v_balance - p_amount;
end;
$$;

revoke execute on function receive_pending_payment(text, numeric, uuid, uuid, text, text) from public, anon;
grant execute on function receive_pending_payment(text, numeric, uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- write_off_pending: admin only.
-- ---------------------------------------------------------------------------
create or replace function write_off_pending(
  p_scope text,
  p_amount numeric,
  p_reason text,
  p_patient_id uuid default null,
  p_customer_phone text default null
)
returns table (entry_id uuid, new_balance numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_phone_norm text;
  v_balance numeric;
  v_entry_id uuid;
begin
  if current_profile_role() <> 'admin' then
    raise exception 'FORBIDDEN: only admin may write off a pending balance.';
  end if;

  if p_scope not in ('charges', 'medicine', 'walkin') then
    raise exception 'VALIDATION_ERROR: unknown scope.';
  end if;

  if trim(coalesce(p_reason, '')) = '' or length(trim(p_reason)) < 5 then
    raise exception 'VALIDATION_ERROR: a reason of at least 5 characters is required.';
  end if;

  if (p_patient_id is null) = (p_customer_phone is null) then
    raise exception 'VALIDATION_ERROR: supply exactly one of patient_id or customer_phone.';
  end if;

  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'VALIDATION_ERROR: amount must be a positive number with at most 2 decimals.';
  end if;

  if p_customer_phone is not null then
    v_phone_norm := normalize_pk_phone(p_customer_phone);
    if v_phone_norm is null then raise exception 'VALIDATION_ERROR: customer phone is not a valid Pakistani number.'; end if;
  end if;

  -- Addendum 20, item 4a: same scope+identity advisory lock as
  -- receive_pending_payment, before reading the balance.
  perform pg_advisory_xact_lock(hashtext('receivable:' || p_scope || ':' || coalesce(p_patient_id::text, v_phone_norm, '')));

  if p_patient_id is not null then
    select
      coalesce(sum(amount) filter (where entry_type = 'due'), 0) - coalesce(sum(amount) filter (where entry_type = 'payment'), 0) - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
    into v_balance
    from receivable_entries where patient_id = p_patient_id and scope = p_scope;
  else
    select
      coalesce(sum(amount) filter (where entry_type = 'due'), 0) - coalesce(sum(amount) filter (where entry_type = 'payment'), 0) - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
    into v_balance
    from receivable_entries where customer_phone = v_phone_norm and scope = p_scope;
  end if;

  if p_amount > v_balance then
    raise exception 'VALIDATION_ERROR: amount % exceeds the current balance of %.', p_amount, v_balance;
  end if;

  insert into receivable_entries (scope, patient_id, customer_phone, customer_name, entry_type, amount, note, created_by)
  select p_scope, p_patient_id, v_phone_norm,
    case when v_phone_norm is not null then (select customer_name from receivable_entries where customer_phone = v_phone_norm and scope = 'walkin' order by created_at desc limit 1) end,
    'writeoff', p_amount, p_reason, auth.uid()
  returning id into v_entry_id;

  perform write_audit_log(auth.uid(), 'pending_balance_written_off', 'receivable_entries', v_entry_id::text,
    jsonb_build_object('scope', p_scope, 'amount', p_amount, 'reason', p_reason, 'patientId', p_patient_id, 'customerPhone', v_phone_norm));

  return query select v_entry_id, v_balance - p_amount;
end;
$$;

revoke execute on function write_off_pending(text, numeric, text, uuid, text) from public, anon;
grant execute on function write_off_pending(text, numeric, text, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Verification: expect 6 rows (finalize_charges, dispense_visit,
-- create_walkin_bill, get_balance, receive_pending_payment, write_off_pending),
-- each with an argument list that includes p_amount_received (first three)
-- or the balance/payment params (last three).
-- ---------------------------------------------------------------------------
select proname, pg_get_function_arguments(oid)
from pg_proc
where proname in ('finalize_charges', 'dispense_visit', 'create_walkin_bill', 'get_balance', 'receive_pending_payment', 'write_off_pending')
order by proname;
