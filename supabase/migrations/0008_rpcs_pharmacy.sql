-- Pharmacy/inventory RPCs — mirror src/lib/data/mock/adapter.ts exactly.

create or replace function stock_in(p_medicine_id uuid, p_quantity numeric, p_is_pack boolean, p_price_per_unit numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_medicine medicines;
  v_base_units numeric;
begin
  if current_profile_role() not in ('pharmacy', 'admin') then
    raise exception 'FORBIDDEN: only pharmacy/admin may stock in.';
  end if;
  if p_quantity <= 0 then raise exception 'VALIDATION_ERROR: quantity must be positive.'; end if;
  if p_price_per_unit <= 0 then raise exception 'VALIDATION_ERROR: price must be positive.'; end if;

  select * into v_medicine from medicines where id = p_medicine_id for update;
  if v_medicine is null then raise exception 'NOT_FOUND: medicine not found.'; end if;

  v_base_units := case when p_is_pack then p_quantity * v_medicine.units_per_pack else p_quantity end;

  perform set_config('app.allow_stock_write', 'true', true);
  update medicines set stock_on_hand = stock_on_hand + v_base_units, price_per_unit = p_price_per_unit where id = p_medicine_id;
  perform set_config('app.allow_stock_write', 'false', true);

  insert into stock_movements (medicine_id, movement_type, quantity, actor_id)
  values (p_medicine_id, 'stock_in', v_base_units, auth.uid());

  perform write_audit_log(auth.uid(), 'stock_in', 'medicine', p_medicine_id::text, jsonb_build_object('baseUnits', v_base_units, 'pricePerUnit', p_price_per_unit));
end;
$$;

create or replace function adjust_stock(p_medicine_id uuid, p_delta_base_units numeric, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_medicine medicines;
  v_new_stock numeric;
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may adjust stock.'; end if;
  if trim(coalesce(p_reason, '')) = '' then raise exception 'VALIDATION_ERROR: a reason is required.'; end if;
  -- Ledger CHECK pinned by type (Addendum 7, correction D): adjustment quantity must be nonzero.
  if p_delta_base_units = 0 then raise exception 'VALIDATION_ERROR: adjustment quantity cannot be zero.'; end if;

  select * into v_medicine from medicines where id = p_medicine_id for update;
  if v_medicine is null then raise exception 'NOT_FOUND: medicine not found.'; end if;

  v_new_stock := v_medicine.stock_on_hand + p_delta_base_units;
  if v_new_stock < 0 then raise exception 'VALIDATION_ERROR: stock cannot go below zero.'; end if;

  perform set_config('app.allow_stock_write', 'true', true);
  update medicines set stock_on_hand = v_new_stock where id = p_medicine_id;
  perform set_config('app.allow_stock_write', 'false', true);

  insert into stock_movements (medicine_id, movement_type, quantity, reason, actor_id)
  values (p_medicine_id, 'adjustment', p_delta_base_units, p_reason, auth.uid());

  perform write_audit_log(auth.uid(), 'stock_adjusted', 'medicine', p_medicine_id::text, jsonb_build_object('deltaBaseUnits', p_delta_base_units, 'reason', p_reason));
end;
$$;

-- dispense_visit: visit-row-locked-first, status re-checked after the lock,
-- per-medicine aggregation, ascending-medicine-id locking order, server-side
-- price recomputation, structured insufficient-stock return, zero-items rule.
-- Grand total = charges total + medicine total (Addendum 7/8 correction A —
-- never visit.consultation_fee directly). Pharmacy dispenses independently of
-- reception's charges-finalize step — the two happen in parallel once the
-- doctor finishes the visit, so there is no charges_finalized_at gate here;
-- the bill's consultation_fee simply reflects whatever charges exist right now.
-- p_added_lines carries medicines pharmacy chose to dispense that the doctor
-- never prescribed — these are never written to visit_medicines (the
-- prescription record stays immutable), only recorded as bill_items with
-- source = 'pharmacy_added'. A medicine present via both a prescribed line and
-- an added line keeps 'prescribed' provenance (quantities merge).
create or replace function dispense_visit(p_visit_id uuid, p_lines jsonb, p_added_lines jsonb default '[]'::jsonb)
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
  v_medicine_total numeric := 0;
  v_charges_total numeric;
  v_bill_id uuid;
  v_bill_number bigint;
  v_med_ids uuid[];
begin
  if current_profile_role() not in ('pharmacy', 'admin') then raise exception 'FORBIDDEN: only pharmacy/admin may dispense.'; end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_visit.status <> 'prescribed' then raise exception 'INVALID_TRANSITION: visit is not ready to dispense.'; end if;

  select count(*) into v_lines_count from jsonb_array_elements(p_lines);
  select count(*) into v_added_lines_count from jsonb_array_elements(p_added_lines);
  select count(*) into v_billable_count from visit_medicines where visit_id = p_visit_id and medicine_id is not null;
  if v_lines_count = 0 and v_added_lines_count = 0 and v_billable_count > 0 then
    raise exception 'VALIDATION_ERROR: at least one medicine must be dispensed when billable lines exist.';
  end if;

  -- Aggregate quantities per medicine (multiple lines can reference the same medicine).
  -- Prescribed lines first, so their provenance always wins when an added line
  -- references the same medicine.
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

  -- Check stock sufficiency, locking medicine rows in ascending id order.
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

        v_medicine_total := v_medicine_total + v_line_total;
      end;
    end loop;
  end if;

  insert into bills (bill_number, visit_id, consultation_fee, medicine_total, grand_total)
  values (v_bill_number, p_visit_id, v_charges_total, v_medicine_total, round(v_charges_total + v_medicine_total, 2))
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

  update visits set status = 'dispensed', dispensed_at = now() where id = p_visit_id;

  perform write_audit_log(auth.uid(), 'visit_dispensed', 'visit', p_visit_id::text, jsonb_build_object('billId', v_bill_id));

  if exists (select 1 from jsonb_array_elements(p_added_lines)) then
    perform write_audit_log(auth.uid(), 'pharmacy_medicines_added', 'visit', p_visit_id::text, jsonb_build_object('billId', v_bill_id, 'addedLines', p_added_lines));
  end if;

  return query select v_bill_id, v_bill_number, v_medicine_total, round(v_charges_total + v_medicine_total, 2);
end;
$$;

revoke execute on function stock_in(uuid, numeric, boolean, numeric) from public, anon;
revoke execute on function adjust_stock(uuid, numeric, text) from public, anon;
revoke execute on function dispense_visit(uuid, jsonb, jsonb) from public, anon;

grant execute on function stock_in(uuid, numeric, boolean, numeric) to authenticated;
grant execute on function adjust_stock(uuid, numeric, text) to authenticated;
grant execute on function dispense_visit(uuid, jsonb, jsonb) to authenticated;
