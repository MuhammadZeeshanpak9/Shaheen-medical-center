-- Addendum 27 (+ amendment) — bill doctor-prescribed tests at pharmacy, on
-- one bill with medicines, instead of at reception.
--
-- SAFE TO RE-RUN: DROP FUNCTION (exact signature) then CREATE, same
-- convention as every prior migration. 0001-0036 are already applied to the
-- live project and are FROZEN; nothing in this file edits them directly.
--
-- RLS correction (see the plan's Context section for the full derivation):
-- pharmacy has NO base-table SELECT on `visits` (migration 0017 drops
-- visits_select_pharmacy_scoped outright), and `visit_tests` was never given
-- its own pharmacy-scoped policy the way `visit_medicines` was. So pharmacy
-- genuinely has zero working read access to `visit_tests` today. Both new
-- read paths below (`pharmacy_visit_tests` and `dispense_visit`'s own
-- p_test_lines validation) are SECURITY DEFINER functions that do their own
-- role/scope check and read `visit_tests`/`tests` from inside their own
-- function body, under the function owner's elevated privileges — this is a
-- brand-new, deliberately narrow read path, not something that "already
-- works via existing policies." No RLS policy on visit_tests/visits is
-- added or widened by this migration, and pharmacy's table-level grants are
-- unchanged.

-- ---------------------------------------------------------------------------
-- 1a. Replace finish_visit: stop inserting 'test' visit_charges rows. While
-- charges are not finalized, also delete any existing 'test' rows for this
-- visit (handles re-finishing a visit that has stale test-charge rows from
-- before this migration, or from a doctor editing the test list after an
-- earlier finish). Every other 0006 behavior — consultation-row insert,
-- symptom/diagnosis/medicine/test child-row syncing — is unchanged.
-- ---------------------------------------------------------------------------
create or replace function finish_visit(
  p_visit_id uuid,
  p_vitals jsonb,
  p_symptom_ids uuid[],
  p_diagnosis_ids uuid[],
  p_test_ids uuid[],
  p_medicines jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
  v_med jsonb;
begin
  if current_profile_role() <> 'doctor' then
    raise exception 'FORBIDDEN: only a doctor may finish a visit.';
  end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_visit.doctor_id <> auth.uid() then raise exception 'FORBIDDEN: not your visit.'; end if;
  if v_visit.status <> 'in_consultation' then
    raise exception 'INVALID_TRANSITION: cannot move visit from % to prescribed.', v_visit.status;
  end if;

  update visits set status = 'prescribed', prescribed_at = now(), vitals = p_vitals where id = p_visit_id;

  delete from visit_symptoms where visit_id = p_visit_id;
  insert into visit_symptoms (visit_id, symptom_id) select p_visit_id, unnest(p_symptom_ids) where p_symptom_ids is not null;

  delete from visit_diagnoses where visit_id = p_visit_id;
  insert into visit_diagnoses (visit_id, diagnosis_id) select p_visit_id, unnest(p_diagnosis_ids) where p_diagnosis_ids is not null;

  delete from visit_tests where visit_id = p_visit_id;
  insert into visit_tests (visit_id, test_id) select p_visit_id, unnest(p_test_ids) where p_test_ids is not null;

  delete from visit_medicines where visit_id = p_visit_id;
  if p_medicines is not null then
    for v_med in select * from jsonb_array_elements(p_medicines) loop
      insert into visit_medicines (visit_id, medicine_id, custom_text, quantity, is_pack, instructions)
      values (
        p_visit_id,
        (v_med->>'medicineId')::uuid,
        v_med->>'customText',
        (v_med->>'quantity')::numeric,
        (v_med->>'isPack')::boolean,
        v_med->>'instructions'
      );
    end loop;
  end if;

  -- Addendum 27: tests are no longer charged at reception. Only sync the
  -- consultation line here; any existing 'test' visit_charges row (from
  -- before this migration, or an earlier finish of this same visit) is
  -- removed while charges are still a draft.
  if v_visit.charges_finalized_at is null then
    if not exists (select 1 from visit_charges where visit_id = p_visit_id and line_type = 'consultation') then
      insert into visit_charges (visit_id, line_type, description, amount, test_id, custom_text, sort_order)
      values (p_visit_id, 'consultation', 'Consultation', v_visit.consultation_fee, null, null, 0);
    end if;

    delete from visit_charges where visit_id = p_visit_id and line_type = 'test';
  end if;

  perform write_audit_log(auth.uid(), 'visit_finished', 'visit', p_visit_id::text, null);
end;
$$;

-- ---------------------------------------------------------------------------
-- 1b. One-time cleanup: remove stale 'test' visit_charges rows left over from
-- before this migration, for visits whose charges are not yet finalized.
-- Finalized visits keep their test-charge rows untouched (their issued
-- receipts/ledger stay as-is — the "legacy rule"). This is a ONE-TIME
-- migration step, not a reusable maintenance query — never re-run it blindly
-- against real data later; see the Addendum 27 plan's edge-case note.
-- ---------------------------------------------------------------------------
do $$
declare
  v_deleted int;
begin
  delete from visit_charges
    where line_type = 'test'
      and visit_id in (select id from visits where charges_finalized_at is null);
  get diagnostics v_deleted = row_count;
  raise notice 'Addendum 27 one-time cleanup: deleted % stale non-finalized test-charge row(s).', v_deleted;
end;
$$;

-- Verification (read-only): must return 0.
select count(*) as remaining_nonfinalized_test_charge_rows
from visit_charges vc
join visits v on v.id = vc.visit_id
where vc.line_type = 'test' and v.charges_finalized_at is null;

-- ---------------------------------------------------------------------------
-- 1c. New RPC: pharmacy_visit_tests(p_visit_id) — a brand-new, deliberately
-- narrow read path (see the Context correction above). SECURITY DEFINER,
-- fixed search_path, restricted to pharmacy/admin, visit must be
-- prescribed/dispensed (mirrors pharmacy_visit_view's own scoping — a
-- pharmacy user gets a clean NOT_FOUND rather than leaking existence of an
-- out-of-scope visit). Returns one row per prescribed test: no patient
-- demographics, vitals, charges, or receipt fields.
-- ---------------------------------------------------------------------------
drop function if exists pharmacy_visit_tests(uuid);

-- visit_tests has a composite primary key (visit_id, test_id) — no own `id`
-- column (migration 0002) — so test_id alone is each row's unique identity
-- here, which the TS adapter uses directly rather than expecting a separate
-- visit_test_id.
create or replace function pharmacy_visit_tests(p_visit_id uuid)
returns table (test_id uuid, test_name text, list_price numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
begin
  if current_profile_role() not in ('pharmacy', 'admin') then
    raise exception 'FORBIDDEN: only pharmacy/admin may read a visit''s prescribed tests.';
  end if;

  select * into v_visit from visits where id = p_visit_id;
  if v_visit is null or v_visit.status not in ('prescribed', 'dispensed') then
    raise exception 'NOT_FOUND: visit not found.';
  end if;

  return query
    select t.id, t.name, t.price_per_test
    from visit_tests vt
    join tests t on t.id = vt.test_id
    where vt.visit_id = p_visit_id
    order by t.name;
end;
$$;

revoke execute on function pharmacy_visit_tests(uuid) from public, anon;
grant execute on function pharmacy_visit_tests(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 1d. Replace dispense_visit: same signature plus a new optional 6th arg
-- p_test_lines. Every existing 0036 behavior (price overrides, custom
-- service lines, discount, ledger, whatsapp reminders, audit, stock
-- movements) stays byte-for-byte. New: after the existing medicine
-- aggregation/stock logic and before the bills insert, process
-- p_test_lines.
-- ---------------------------------------------------------------------------
drop function if exists dispense_visit(uuid, jsonb, jsonb, numeric, numeric);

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
  -- Addendum 27: test-line processing state.
  v_test_line jsonb;
  v_test_id uuid;
  v_test_ids_seen uuid[] := '{}';
  v_test_name text;
  v_test_list_price numeric;
  v_test_unit_price numeric;
  v_test_effective_price numeric;
  v_test_has_override boolean;
  v_tests_total numeric := 0;
  v_tests_billed_count int := 0;
  v_tests_not_billed jsonb := '[]'::jsonb;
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
  -- Addendum 27: this guard counts MEDICINES only, unchanged — a tests-only
  -- visit (zero prescribed medicines) must dispense fine with only p_test_lines.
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

  -- Addendum 27: validate + total p_test_lines. Reads visit_tests/tests from
  -- inside THIS function's own SECURITY DEFINER body — pharmacy cannot read
  -- visit_tests directly at all (see the Context correction at the top of
  -- this file); this function can only see it because it runs with the
  -- function owner's elevated privileges.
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

    if v_test_name is null then
      raise exception 'VALIDATION_ERROR: test % is not prescribed for this visit.', v_test_id;
    end if;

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

  -- Tests' total folds into v_medicine_subtotal (same column, now
  -- semantically "pharmacy subtotal", not renamed since 0001-0036 are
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

  -- Addendum 27: one bill_items row per billed test (never for a skipped,
  -- unpriced one — those produce no row at all, matching the "unpriced stays
  -- excluded" idiom used for custom medicine lines above).
  for v_test_line in select * from jsonb_array_elements(p_test_lines) loop
    v_test_id := (v_test_line->>'testId')::uuid;
    select t.name, t.price_per_test into v_test_name, v_test_list_price
    from visit_tests vt join tests t on t.id = vt.test_id
    where vt.visit_id = p_visit_id and vt.test_id = v_test_id;

    if jsonb_typeof(v_test_line->'unitPrice') = 'number' then
      v_test_effective_price := (v_test_line->>'unitPrice')::numeric;
    else
      v_test_effective_price := v_test_list_price;
    end if;

    if v_test_effective_price is not null then
      insert into bill_items (bill_id, kind, medicine_id, test_id, service_id, line_name, quantity_base_units, price_per_unit, line_total, source)
      values (v_bill_id, 'test', null, v_test_id, null, v_test_name, 1, v_test_effective_price, v_test_effective_price, 'prescribed');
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
    'testsNotBilled', v_tests_not_billed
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
