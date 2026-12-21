-- Addendum 23, Phase 1, Stage 1.5/D (medicine pack-size/price CSV batch
-- update) and Amendment F (tests CSV import). Both are admin-only,
-- transactional, all-or-nothing CSV batch tools sharing the same shape:
-- client parses+previews the CSV, sends validated rows as jsonb, server
-- re-validates and applies in one transaction.
--
-- SAFE TO RE-RUN: DROP FUNCTION (exact signature) then CREATE, then explicit
-- REVOKE/GRANT — a second paste reproduces the same end state. Migrations
-- 0001-0032 are already applied and FROZEN; nothing here touches them.

-- ---------------------------------------------------------------------------
-- update_medicine_pack_sizes: admin-only batch update of units_per_pack/
-- price_per_unit by medicine code. Never creates a medicine, never touches
-- stock_on_hand. price_per_unit is column-locked by 0009's trigger, so the
-- update is wrapped in the same app.allow_stock_write dance import_opening_
-- stock already uses.
-- ---------------------------------------------------------------------------
drop function if exists update_medicine_pack_sizes(jsonb);

create or replace function update_medicine_pack_sizes(p_rows jsonb)
returns table (updated_code text, updated_name text, rejected_code text, rejected_reason text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb;
  v_medicine medicines;
  v_code text;
  v_units_per_pack numeric;
  v_price_per_unit numeric;
  v_count int;
  v_seen text[] := array[]::text[];
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may batch-update pack sizes.'; end if;

  select count(*) into v_count from jsonb_array_elements(p_rows);
  if v_count = 0 then raise exception 'VALIDATION_ERROR: no rows to apply.'; end if;
  if v_count > 2000 then raise exception 'VALIDATION_ERROR: too many rows (max 2000).'; end if;

  -- Reject in-file duplicate codes before touching anything.
  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_code := v_row->>'code';
    if v_code is null or trim(v_code) = '' then raise exception 'VALIDATION_ERROR: a row is missing its code.'; end if;
    if v_code = any(v_seen) then raise exception 'VALIDATION_ERROR: duplicate code in file: %', v_code; end if;
    v_seen := array_append(v_seen, v_code);

    if v_row ? 'unitsPerPack' and v_row->>'unitsPerPack' is not null then
      v_units_per_pack := (v_row->>'unitsPerPack')::numeric;
      if v_units_per_pack <> floor(v_units_per_pack) or v_units_per_pack < 1 then
        raise exception 'VALIDATION_ERROR: invalid units_per_pack for %: must be an integer >= 1.', v_code;
      end if;
    end if;

    if v_row ? 'pricePerUnit' and v_row->>'pricePerUnit' is not null then
      v_price_per_unit := (v_row->>'pricePerUnit')::numeric;
      if v_price_per_unit < 0 or round(v_price_per_unit, 2) <> v_price_per_unit then
        raise exception 'VALIDATION_ERROR: invalid price_per_unit for %: must be >= 0 with at most 2 decimal places.', v_code;
      end if;
    end if;
  end loop;

  perform set_config('app.allow_stock_write', 'true', true);

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_code := v_row->>'code';
    select * into v_medicine from medicines where code = v_code;
    if v_medicine is null then
      rejected_code := v_code;
      rejected_reason := 'Unknown code — medicines are never created by this tool.';
      updated_code := null;
      updated_name := null;
      return next;
      continue;
    end if;

    if v_row ? 'unitsPerPack' and v_row->>'unitsPerPack' is not null then
      update medicines set units_per_pack = (v_row->>'unitsPerPack')::int where id = v_medicine.id;
    end if;
    if v_row ? 'pricePerUnit' and v_row->>'pricePerUnit' is not null then
      update medicines set price_per_unit = (v_row->>'pricePerUnit')::numeric where id = v_medicine.id;
    end if;

    updated_code := v_medicine.code;
    updated_name := v_medicine.name;
    rejected_code := null;
    rejected_reason := null;
    return next;
  end loop;

  perform set_config('app.allow_stock_write', 'false', true);

  perform write_audit_log(auth.uid(), 'medicine_pack_sizes_updated', 'medicine', 'batch',
    jsonb_build_object('rowCount', v_count));

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_code := v_row->>'code';
    select * into v_medicine from medicines where code = v_code;
    if v_medicine is not null then
      perform write_audit_log(auth.uid(), 'medicine_repriced', 'medicine', v_medicine.id::text,
        jsonb_build_object('code', v_medicine.code));
    end if;
  end loop;
end;
$$;

revoke execute on function update_medicine_pack_sizes(jsonb) from public, anon;
grant execute on function update_medicine_pack_sizes(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- import_tests (Amendment F): admin-only batch import/price-update for the
-- `tests` list. Matches an existing test by code if given, else by
-- case-insensitive trimmed name; a match's price is updated only if the row
-- gives a DIFFERENT price; a non-match is inserted with a generated code
-- following add_list_item's own TEST#### numbering (0010); never deletes or
-- deactivates. All-or-nothing: in-file duplicate codes/names are rejected up
-- front (the whole batch, before any write), same pattern as
-- update_medicine_pack_sizes's duplicate-code guard above.
-- ---------------------------------------------------------------------------
drop function if exists import_tests(jsonb);

create or replace function import_tests(p_rows jsonb)
returns table (outcome text, test_code text, test_name text, old_price numeric, new_price numeric, rejected_reason text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb;
  v_name text;
  v_code text;
  v_price numeric;
  v_count int;
  v_existing tests;
  v_new_id uuid;
  v_test_count bigint;
  v_seen_codes text[] := array[]::text[];
  v_seen_names text[] := array[]::text[];
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may import tests.'; end if;

  select count(*) into v_count from jsonb_array_elements(p_rows);
  if v_count = 0 then raise exception 'VALIDATION_ERROR: no rows to apply.'; end if;
  if v_count > 2000 then raise exception 'VALIDATION_ERROR: too many rows (max 2000).'; end if;

  -- Reject in-file duplicates (by code, or by case-insensitive trimmed name
  -- when no code is given) before touching anything — all-or-nothing.
  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_name := trim(coalesce(v_row->>'name', ''));
    if v_name = '' then raise exception 'VALIDATION_ERROR: a row is missing its name.'; end if;

    v_code := nullif(trim(coalesce(v_row->>'code', '')), '');
    if v_code is not null then
      if v_code = any(v_seen_codes) then raise exception 'VALIDATION_ERROR: duplicate code in file: %', v_code; end if;
      v_seen_codes := array_append(v_seen_codes, v_code);
    else
      if lower(v_name) = any(v_seen_names) then raise exception 'VALIDATION_ERROR: duplicate name in file: %', v_name; end if;
      v_seen_names := array_append(v_seen_names, lower(v_name));
    end if;

    if v_row ? 'pricePerTest' and v_row->>'pricePerTest' is not null then
      v_price := (v_row->>'pricePerTest')::numeric;
      if v_price < 0 or round(v_price, 2) <> v_price then
        raise exception 'VALIDATION_ERROR: invalid price for %: must be >= 0 with at most 2 decimal places.', v_name;
      end if;
    end if;
  end loop;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_name := trim(v_row->>'name');
    v_code := nullif(trim(coalesce(v_row->>'code', '')), '');
    v_price := case when v_row ? 'pricePerTest' and v_row->>'pricePerTest' is not null then (v_row->>'pricePerTest')::numeric else null end;

    if v_code is not null then
      select * into v_existing from tests where code = v_code;
    else
      select * into v_existing from tests where lower(name) = lower(v_name);
    end if;

    if v_existing is null then
      select count(*) into v_test_count from tests;
      insert into tests (code, name, price_per_test)
      values (coalesce(v_code, 'TEST' || lpad((v_test_count + 1)::text, 4, '0')), v_name, v_price)
      returning id into v_new_id;

      perform write_audit_log(auth.uid(), 'list_item_added', 'test', v_new_id::text, jsonb_build_object('name', v_name, 'via', 'csv_import'));

      outcome := 'inserted';
      test_code := coalesce(v_code, (select code from tests where id = v_new_id));
      test_name := v_name;
      old_price := null;
      new_price := v_price;
      rejected_reason := null;
      return next;
    elsif v_price is not null and v_price is distinct from v_existing.price_per_test then
      update tests set price_per_test = v_price where id = v_existing.id;

      perform write_audit_log(auth.uid(), 'test_price_changed', 'test', v_existing.id::text,
        jsonb_build_object('oldPrice', v_existing.price_per_test, 'newPrice', v_price, 'via', 'csv_import'));

      outcome := 'price_changed';
      test_code := v_existing.code;
      test_name := v_existing.name;
      old_price := v_existing.price_per_test;
      new_price := v_price;
      rejected_reason := null;
      return next;
    else
      outcome := 'unchanged';
      test_code := v_existing.code;
      test_name := v_existing.name;
      old_price := v_existing.price_per_test;
      new_price := v_existing.price_per_test;
      rejected_reason := null;
      return next;
    end if;
  end loop;

  perform write_audit_log(auth.uid(), 'tests_imported', 'test', 'batch', jsonb_build_object('rowCount', v_count));
end;
$$;

revoke execute on function import_tests(jsonb) from public, anon;
grant execute on function import_tests(jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Verification: expect update_medicine_pack_sizes(jsonb) and import_tests(jsonb)
-- to appear once each below.
-- ---------------------------------------------------------------------------
select proname, pg_get_function_arguments(oid)
from pg_proc
where proname in ('update_medicine_pack_sizes', 'import_tests')
order by proname;
