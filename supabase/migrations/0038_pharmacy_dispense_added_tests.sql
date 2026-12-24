-- Addendum 28 — Pharmacy Tests section: remove prescribed tests, add extra
-- tests not ordered by the doctor (parity with the existing medicines flow).
--
-- SAFE TO RE-RUN: DROP FUNCTION (exact signature) then CREATE, same
-- convention as every prior migration. 0001-0037 are already applied to the
-- live project and are FROZEN; nothing in this file edits them directly.
--
-- This migration touches ONLY dispense_visit's test-line handling. Every
-- other 0037 behavior (medicine lines, added medicine lines, discount,
-- stock, ledger, whatsapp reminders, finish_visit, pharmacy_visit_tests) is
-- copied byte-for-byte and unchanged.
--
-- What changes vs. 0037:
--   1. A test line whose testId is NOT in this visit's visit_tests is no
--      longer always rejected. It is accepted when the line carries
--      "added": true AND the test exists AND tests.is_active = true;
--      otherwise it is still rejected with a VALIDATION_ERROR. A testId
--      that IS prescribed is always treated as prescribed, even if the
--      line also carries "added": true (that flag is simply ignored).
--   2. bill_items.source for a billed test is 'prescribed' when the test
--      came from visit_tests, 'pharmacy_added' when it did not — reusing
--      the bill_item_source enum value that has existed since migration
--      0001 for exactly this purpose (no new enum value added here).
--   3. The visit_dispensed audit row gains two new keys: testsAdded
--      (one entry per billed added test) and testsRemoved (every test in
--      this visit's visit_tests that does not appear, by testId, anywhere
--      in p_test_lines — i.e. a prescribed test the pharmacist explicitly
--      left out of the bill). visit_tests itself is never written to by
--      dispense_visit — the doctor's prescribed-test record stays exactly
--      as the doctor left it; "removed" only ever means "not billed."
--
-- Apply order: this migration MUST be applied before the Addendum 28
-- frontend/adapter code is deployed. New code sending an "added": true test
-- line, or omitting a prescribed test, against the OLD (0037) function will
-- hit 0037's stricter "not prescribed for this visit" rejection and will
-- never see the new testsAdded/testsRemoved audit fields. Old (0037-era)
-- code calling the NEW (0038) function keeps working unchanged — 0038 only
-- loosens a validation rule and adds audit fields; it never changes the
-- function signature or removes any behavior old callers rely on.

-- ---------------------------------------------------------------------------
-- Replace dispense_visit: same 6-arg signature as 0037, no new argument.
-- ---------------------------------------------------------------------------
drop function if exists dispense_visit(uuid, jsonb, jsonb, numeric, numeric, jsonb);

create or replace function dispense_visit(
  p_visit_id uuid,
  p_lines jsonb,
  p_added_lines jsonb default '[]'::jsonb,
  p_discount_percent numeric default 0,
  p_amount_received numeric default null,
  p_test_lines jsonb default '[]'::jsonb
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
  v_price_overrides jsonb := '[]'::jsonb;
  v_custom_total numeric := 0;
  -- Addendum 27/28: test-line processing state.
  v_test_line jsonb;
  v_test_id uuid;
  v_test_ids_seen uuid[] := '{}';
  v_test_name text;
  v_test_list_price numeric;
  v_test_unit_price numeric;
  v_test_effective_price numeric;
  v_test_has_override boolean;
  v_test_is_prescribed boolean;
  v_test_is_added boolean;
  v_test_source bill_item_source;
  v_test_sources jsonb := '{}'::jsonb;
  v_tests_total numeric := 0;
  v_tests_billed_count int := 0;
  v_tests_not_billed jsonb := '[]'::jsonb;
  v_tests_added jsonb := '[]'::jsonb;
  v_tests_removed jsonb := '[]'::jsonb;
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
  -- This guard counts prescribed MEDICINES only, unchanged from 0037 — a
  -- tests-only visit (zero prescribed medicines) must dispense fine with
  -- only p_test_lines, and this guard never fires based on tests.
  select count(*) into v_billable_count from visit_medicines where visit_id = p_visit_id and medicine_id is not null;
  if v_lines_count = 0 and v_added_lines_count = 0 and v_billable_count > 0 then
    raise exception 'VALIDATION_ERROR: at least one medicine must be dispensed when billable lines exist.';
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    select * into v_vm from visit_medicines where id = (v_line->>'visitMedicineId')::uuid and visit_id = p_visit_id;
    if v_vm is null then raise exception 'VALIDATION_ERROR: a line does not belong to this visit.'; end if;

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

  -- Addendum 28: validate + total p_test_lines. A testId already in this
  -- visit's visit_tests is prescribed (as in 0037). A testId NOT in
  -- visit_tests is allowed only when the line carries "added": true AND the
  -- test exists AND is active — otherwise rejected. Reads visit_tests/tests
  -- only from inside THIS function's own SECURITY DEFINER body; pharmacy
  -- cannot read visit_tests directly at all (see 0037's Context correction).
  -- visit_tests itself is never written to here — an added test is only
  -- ever a bill_items row, never a doctor-prescribed record.
  for v_test_line in select * from jsonb_array_elements(p_test_lines) loop
    v_test_id := (v_test_line->>'testId')::uuid;

    if v_test_id = any(v_test_ids_seen) then
      raise exception 'VALIDATION_ERROR: duplicate test line for test %.', v_test_id;
    end if;
    v_test_ids_seen := v_test_ids_seen || v_test_id;

    select t.name, t.price_per_test into v_test_name, v_test_list_price
    from visit_tests vt
    join tests t on t.id = vt.test_id
    where vt.visit_id = p_visit_id and vt.test_id = v_test_id;

    v_test_is_prescribed := v_test_name is not null;

    if v_test_is_prescribed then
      v_test_source := 'prescribed';
    else
      v_test_is_added := coalesce((v_test_line->>'added')::boolean, false);
      if not v_test_is_added then
        raise exception 'VALIDATION_ERROR: test % is not prescribed for this visit and was not added by pharmacy.', v_test_id;
      end if;

      select t.name, t.price_per_test into v_test_name, v_test_list_price
      from tests t
      where t.id = v_test_id and t.is_active = true;

      if v_test_name is null then
        raise exception 'VALIDATION_ERROR: test % is not prescribed for this visit, or is not an active test.', v_test_id;
      end if;

      v_test_source := 'pharmacy_added';
    end if;

    v_test_sources := jsonb_set(v_test_sources, array[v_test_id::text], to_jsonb(v_test_source::text));

    v_test_has_override := false;
    if jsonb_typeof(v_test_line->'unitPrice') = 'number' then
      v_test_unit_price := (v_test_line->>'unitPrice')::numeric;
      if v_test_unit_price < 0 or v_test_unit_price <> round(v_test_unit_price, 2) then
        raise exception 'VALIDATION_ERROR: test unit price must be a non-negative number with at most 2 decimals.';
      end if;
      if v_test_list_price is not null and v_test_list_price > 0 and v_test_unit_price > v_test_list_price * 10 then
        raise exception 'VALIDATION_ERROR: unit price (%) cannot exceed 10x the list price (%) for %.', v_test_unit_price, v_test_list_price, v_test_name;
      end if;
      v_test_effective_price := v_test_unit_price;
      v_test_has_override := true;
    elsif v_test_line ? 'unitPrice' and jsonb_typeof(v_test_line->'unitPrice') not in ('null') then
      raise exception 'VALIDATION_ERROR: test unit price must be a non-negative number with at most 2 decimals.';
    else
      v_test_effective_price := v_test_list_price;
    end if;

    if v_test_effective_price is null then
      -- No override given and no list price exists: skip, not billed, no error.
      v_tests_not_billed := v_tests_not_billed || jsonb_build_object('testId', v_test_id, 'testName', v_test_name);
      continue;
    end if;

    v_tests_total := v_tests_total + v_test_effective_price;
    v_tests_billed_count := v_tests_billed_count + 1;

    if not v_test_is_prescribed then
      v_tests_added := v_tests_added || jsonb_build_object('testId', v_test_id, 'testName', v_test_name, 'chargedPrice', v_test_effective_price);
    end if;

    -- An override that actually differs from the list price (including a
    -- NULL list price, where ANY override is by definition "different")
    -- appends to the same dispense_price_override audit action medicines
    -- already use, with testId/testName/listPrice/chargedPrice fields.
    if v_test_has_override and v_test_effective_price is distinct from v_test_list_price then
      v_price_overrides := v_price_overrides || jsonb_build_object(
        'testId', v_test_id, 'testName', v_test_name,
        'listPrice', v_test_list_price, 'chargedPrice', v_test_effective_price
      );
    end if;
  end loop;

  -- Addendum 28: every prescribed test whose testId never appeared in
  -- p_test_lines at all was explicitly left out of this bill by pharmacy.
  select coalesce(jsonb_agg(jsonb_build_object('testId', vt.test_id, 'testName', t.name)), '[]'::jsonb)
  into v_tests_removed
  from visit_tests vt
  join tests t on t.id = vt.test_id
  where vt.visit_id = p_visit_id and not (vt.test_id = any(v_test_ids_seen));

  -- Tests' total folds into v_medicine_subtotal (same column, now
  -- semantically "pharmacy subtotal", not renamed since 0001-0037 are
  -- frozen) so discount %, medicine_total, grand_total, received/pending,
  -- and the existing 'medicine'-scope receivable_entries ledger all keep
  -- working unchanged.
  v_medicine_subtotal := v_medicine_subtotal + v_tests_total;

  v_discount_amount := round(v_medicine_subtotal * (p_discount_percent / 100), 2);
  v_medicine_total := round(v_medicine_subtotal - v_discount_amount, 2);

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

  -- Addendum 28: one bill_items row per billed test (never for a skipped,
  -- unpriced one), source 'prescribed' or 'pharmacy_added' per test.
  for v_test_line in select * from jsonb_array_elements(p_test_lines) loop
    v_test_id := (v_test_line->>'testId')::uuid;
    v_test_source := (v_test_sources->>(v_test_id::text))::bill_item_source;

    select t.name, t.price_per_test into v_test_name, v_test_list_price from tests t where t.id = v_test_id;

    if jsonb_typeof(v_test_line->'unitPrice') = 'number' then
      v_test_effective_price := (v_test_line->>'unitPrice')::numeric;
    else
      v_test_effective_price := v_test_list_price;
    end if;

    if v_test_effective_price is not null then
      insert into bill_items (bill_id, kind, medicine_id, test_id, service_id, line_name, quantity_base_units, price_per_unit, line_total, source)
      values (v_bill_id, 'test', null, v_test_id, null, v_test_name, 1, v_test_effective_price, v_test_effective_price, v_test_source);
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
    'pending', v_medicine_total - v_received,
    'testsBilledCount', v_tests_billed_count,
    'testsTotal', v_tests_total,
    'testsNotBilled', v_tests_not_billed,
    'testsAdded', v_tests_added,
    'testsRemoved', v_tests_removed
  ));

  if exists (select 1 from jsonb_array_elements(p_added_lines)) then
    perform write_audit_log(auth.uid(), 'pharmacy_medicines_added', 'visit', p_visit_id::text, jsonb_build_object('billId', v_bill_id, 'addedLines', p_added_lines));
  end if;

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

revoke execute on function dispense_visit(uuid, jsonb, jsonb, numeric, numeric, jsonb) from public, anon;
grant execute on function dispense_visit(uuid, jsonb, jsonb, numeric, numeric, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Verification (read-only)
-- ---------------------------------------------------------------------------
select proname, pg_get_function_identity_arguments(oid) as args from pg_proc where proname = 'dispense_visit';
select proname, pg_get_function_identity_arguments(oid) as args from pg_proc where proname = 'pharmacy_visit_tests';
