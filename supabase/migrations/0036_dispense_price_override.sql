-- Addendum 23, Phase 2, Stage 5: pharmacy per-line price override at dispense
-- time, plus non-inventory (custom-text) prescribed medicines billed as a
-- 'service' line with no stock movement.
--
-- SAFE TO RE-RUN: this file is DROP FUNCTION (exact signature) then CREATE,
-- same convention as every prior migration. 0001-0033 and 0035 are already
-- applied to the live project and are FROZEN; nothing in this file touches
-- them directly except replacing dispense_visit's body (same 5-arg signature
-- the function has had since 0024 — callers are unaffected unless they start
-- sending the new optional per-line fields).
--
-- dispense_visit's jsonb line shape gains two OPTIONAL fields, read the same
-- way create_walkin_bill already reads its own optional `unitPrice` override
-- (0024, lines ~527-533: `jsonb_typeof(v_line->'unitPrice') = 'number'`) —
-- this file copies that exact validation idiom rather than inventing a new
-- one:
--   - unitPrice (p_lines / p_added_lines): charge this price per base unit
--     instead of the medicine's own price_per_unit. Must be a JSON number
--     (not null, not a string), >= 0, at most 2 decimals, and at most 10x
--     the medicine's current price_per_unit (a typo/fat-finger guard, not a
--     business rule — raises VALIDATION_ERROR). Omitted/absent: byte-for-
--     byte identical behavior to before this migration.
--   - customText lines (visit_medicines.medicine_id is null): previously
--     hard-rejected by `if v_vm.medicine_id is null then raise exception
--     'VALIDATION_ERROR: free-text medicines cannot be dispensed'` (0008,
--     0014, 0016, 0018, 0024 — every prior version). This migration instead
--     allows them through the SAME p_lines array as a stock line would use,
--     as long as the UI also attaches a REQUIRED `price` (not `unitPrice` —
--     a distinct field name since the two are priced per LINE, not per base
--     unit: a custom line has no concept of a medicine's "base unit"). When
--     a custom line's price is absent/null, it is silently skipped (not
--     billed) — the same "unpriced custom line stays excluded" behavior the
--     UI already relies on for charges lines elsewhere in this app. Billed
--     as a bill_items row with kind = 'service' (medicine_id null, test_id
--     null, service_id null — the exact shape 0020 already created and
--     allows via bill_items_kind_shape for walk-in service lines), line_name
--     = the visit_medicines.custom_text snapshot, NO stock_movements row,
--     and the medicines table/stock_on_hand is never touched for these
--     lines (the aggregation-by-medicine-id loop below only ever sees real
--     medicine ids, since custom lines have none to aggregate under).
--
-- Every other 0024/0028/0029 behavior is unchanged: discount-percent
-- application, 2-decimal ledger rounding, idempotency-key handling on
-- create_walkin_bill (not touched by this file), `for update` row locks on
-- `visits`/`medicines` (dispense_visit has never used an advisory lock —
-- confirmed by reading 0024/0028/0029, there is no
-- pg_advisory_xact_lock call anywhere inside dispense_visit; only
-- create_walkin_bill/receive_pending_payment use advisory locks, and this
-- file does not touch either of those).

drop function if exists dispense_visit(uuid, jsonb, jsonb, numeric, numeric);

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
  -- medicine_id (text) -> effective override unit price (numeric), only for
  -- medicines where every aggregated line agreed (or only one line exists);
  -- a medicine with conflicting per-line overrides keeps NO override key
  -- here and falls back to price_per_unit for that medicine's whole
  -- aggregated quantity (conflicting overrides across split/added lines for
  -- the SAME medicine is an edge case the UI never produces today — pharmacy
  -- edits one line per medicine — so "last override for that medicine wins"
  -- would be surprising; "no override at all if they disagree" fails safe).
  v_overrides jsonb := '{}'::jsonb;
  v_line_override numeric;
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
  -- Stage 5.2: one dispense_price_override audit row per overridden line.
  v_price_overrides jsonb := '[]'::jsonb;
  -- Stage 5.3: custom (non-inventory) prescribed lines billed as 'service'.
  v_custom_total numeric := 0;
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

    -- Stage 5.3: a custom (non-inventory) prescribed line. Billed as a
    -- 'service' bill_items row with a required, line-level `price` (> 0
    -- when present at all) — never touches medicines/stock_movements. Only
    -- VALIDATED here; the actual bill_items insert happens later, after
    -- v_bill_id exists (see the loop over p_lines further below).
    if v_vm.medicine_id is null then
      if jsonb_typeof(v_line->'price') = 'number' then
        if coalesce((v_line->>'quantity')::numeric, 1) <= 0 then
          raise exception 'VALIDATION_ERROR: a custom line quantity must be positive.';
        end if;
        if (v_line->>'price')::numeric <= 0 or (v_line->>'price')::numeric <> round((v_line->>'price')::numeric, 2) then
          raise exception 'VALIDATION_ERROR: a custom line price must be a positive number with at most 2 decimals.';
        end if;
        v_custom_total := v_custom_total + round(coalesce((v_line->>'quantity')::numeric, 1) * (v_line->>'price')::numeric, 2);
      elsif v_line ? 'price' and jsonb_typeof(v_line->'price') not in ('null') then
        raise exception 'VALIDATION_ERROR: a custom line price must be a positive number with at most 2 decimals.';
      end if;
      -- No price given at all (absent or JSON null): stays excluded from
      -- the bill entirely, same as today's behavior for an unpriced custom
      -- line — do not aggregate, do not raise.
      continue;
    end if;

    select * into v_medicine from medicines where id = v_vm.medicine_id;
    v_base_units := case when (v_line->>'isPack')::boolean then (v_line->>'quantity')::numeric * v_medicine.units_per_pack else (v_line->>'quantity')::numeric end;

    v_aggregated := jsonb_set(
      v_aggregated,
      array[v_vm.medicine_id::text],
      to_jsonb(coalesce((v_aggregated->(v_vm.medicine_id::text))::numeric, 0) + v_base_units)
    );
    v_sources := jsonb_set(v_sources, array[v_vm.medicine_id::text], to_jsonb('prescribed'::text));

    if jsonb_typeof(v_line->'unitPrice') = 'number' then
      v_line_override := (v_line->>'unitPrice')::numeric;
      if v_line_override < 0 or v_line_override <> round(v_line_override, 2) then
        raise exception 'VALIDATION_ERROR: unit price must be a non-negative number with at most 2 decimals.';
      end if;
      if v_medicine.price_per_unit > 0 and v_line_override > v_medicine.price_per_unit * 10 then
        raise exception 'VALIDATION_ERROR: unit price (%) cannot exceed 10x the list price (%) for %.', v_line_override, v_medicine.price_per_unit, v_medicine.name;
      end if;
      if not (v_overrides ? v_vm.medicine_id::text) or (v_overrides->>(v_vm.medicine_id::text))::numeric = v_line_override then
        v_overrides := jsonb_set(v_overrides, array[v_vm.medicine_id::text], to_jsonb(v_line_override));
      else
        -- Conflicting override for the same medicine across multiple lines
        -- (should not happen from this UI) — fail safe to list price for
        -- this medicine rather than guess which override "wins".
        v_overrides := v_overrides - v_vm.medicine_id::text;
      end if;
    elsif v_line ? 'unitPrice' and jsonb_typeof(v_line->'unitPrice') not in ('null') then
      raise exception 'VALIDATION_ERROR: unit price must be a non-negative number with at most 2 decimals.';
    end if;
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

    if jsonb_typeof(v_line->'unitPrice') = 'number' then
      v_line_override := (v_line->>'unitPrice')::numeric;
      if v_line_override < 0 or v_line_override <> round(v_line_override, 2) then
        raise exception 'VALIDATION_ERROR: unit price must be a non-negative number with at most 2 decimals.';
      end if;
      if v_medicine.price_per_unit > 0 and v_line_override > v_medicine.price_per_unit * 10 then
        raise exception 'VALIDATION_ERROR: unit price (%) cannot exceed 10x the list price (%) for %.', v_line_override, v_medicine.price_per_unit, v_medicine.name;
      end if;
      if not (v_overrides ? v_medicine.id::text) or (v_overrides->>(v_medicine.id::text))::numeric = v_line_override then
        v_overrides := jsonb_set(v_overrides, array[v_medicine.id::text], to_jsonb(v_line_override));
      else
        v_overrides := v_overrides - v_medicine.id::text;
      end if;
    elsif v_line ? 'unitPrice' and jsonb_typeof(v_line->'unitPrice') not in ('null') then
      raise exception 'VALIDATION_ERROR: unit price must be a non-negative number with at most 2 decimals.';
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
        v_effective_price numeric := coalesce((v_overrides->>(v_med_id::text))::numeric, v_medicine.price_per_unit);
        v_line_total numeric := round(v_needed * v_effective_price, 2);
      begin
        perform set_config('app.allow_stock_write', 'true', true);
        update medicines set stock_on_hand = stock_on_hand - v_needed where id = v_med_id;
        perform set_config('app.allow_stock_write', 'false', true);

        insert into stock_movements (medicine_id, movement_type, quantity, actor_id, visit_id)
        values (v_med_id, 'sale', -v_needed, auth.uid(), p_visit_id);

        v_medicine_subtotal := v_medicine_subtotal + v_line_total;

        if v_overrides ? v_med_id::text and v_effective_price is distinct from v_medicine.price_per_unit then
          v_price_overrides := v_price_overrides || jsonb_build_object(
            'medicineId', v_med_id, 'medicineName', v_medicine.name,
            'listPrice', v_medicine.price_per_unit, 'chargedPrice', v_effective_price
          );
        end if;
      end;
    end loop;
  end if;

  v_medicine_subtotal := v_medicine_subtotal + v_custom_total;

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
      declare
        v_effective_price numeric := coalesce((v_overrides->>(v_med_id::text))::numeric, v_medicine.price_per_unit);
      begin
        insert into bill_items (bill_id, kind, medicine_id, line_name, quantity_base_units, price_per_unit, line_total, source)
        values (
          v_bill_id, 'stock', v_med_id, v_medicine.name, (v_aggregated->(v_med_id::text))::numeric, v_effective_price,
          round((v_aggregated->(v_med_id::text))::numeric * v_effective_price, 2),
          (v_sources->>(v_med_id::text))::bill_item_source
        );
      end;
    end loop;
  end if;

  -- Stage 5.3: custom (non-inventory) prescribed lines — inserted here, now
  -- that v_bill_id exists (validated earlier in the first p_lines loop).
  for v_line in select * from jsonb_array_elements(p_lines) loop
    select * into v_vm from visit_medicines where id = (v_line->>'visitMedicineId')::uuid and visit_id = p_visit_id;
    if v_vm.medicine_id is null and jsonb_typeof(v_line->'price') = 'number' then
      declare
        v_custom_qty numeric := coalesce((v_line->>'quantity')::numeric, 1);
        v_custom_price numeric := (v_line->>'price')::numeric;
      begin
        insert into bill_items (bill_id, kind, medicine_id, test_id, service_id, line_name, quantity_base_units, price_per_unit, line_total, source)
        values (v_bill_id, 'service', null, null, null, v_vm.custom_text, v_custom_qty, v_custom_price, round(v_custom_qty * v_custom_price, 2), 'prescribed');
      end;
    end if;
  end loop;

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

  -- Stage 5.2: one dispense_price_override audit row per overridden line.
  if jsonb_array_length(v_price_overrides) > 0 then
    perform write_audit_log(auth.uid(), 'dispense_price_override', 'visit', p_visit_id::text, jsonb_build_object('billId', v_bill_id, 'overrides', v_price_overrides));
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
-- Verification (read-only)
-- ---------------------------------------------------------------------------
select
  p.proname,
  pg_get_function_identity_arguments(p.oid) as args
from pg_proc p
where p.proname = 'dispense_visit';
