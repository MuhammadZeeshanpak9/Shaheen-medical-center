-- Admin: list management, test pricing, settings. Mirrors adapter.ts exactly.

create or replace function add_list_item(p_list_type text, p_name text, p_price_per_test numeric default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_prefix text;
  v_code text;
  v_count bigint;
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may add list items.'; end if;
  if trim(coalesce(p_name, '')) = '' then raise exception 'VALIDATION_ERROR: name is required.'; end if;
  if p_list_type = 'medicine' then raise exception 'FORBIDDEN: medicines are managed via stock_in/create flow.'; end if;
  if p_price_per_test is not null and p_price_per_test < 0 then raise exception 'VALIDATION_ERROR: price cannot be negative.'; end if;

  v_prefix := case p_list_type when 'symptom' then 'SYM' when 'diagnosis' then 'DX' when 'test' then 'TEST' end;

  if p_list_type = 'symptom' then
    select count(*) into v_count from symptoms;
    v_code := v_prefix || lpad((v_count + 1)::text, 4, '0');
    insert into symptoms (code, name) values (v_code, trim(p_name)) returning id into v_id;
  elsif p_list_type = 'diagnosis' then
    select count(*) into v_count from diagnoses;
    v_code := v_prefix || lpad((v_count + 1)::text, 4, '0');
    insert into diagnoses (code, name) values (v_code, trim(p_name)) returning id into v_id;
  elsif p_list_type = 'test' then
    select count(*) into v_count from tests;
    v_code := v_prefix || lpad((v_count + 1)::text, 4, '0');
    insert into tests (code, name, price_per_test) values (v_code, trim(p_name), p_price_per_test) returning id into v_id;
  else
    raise exception 'VALIDATION_ERROR: unknown list type.';
  end if;

  perform write_audit_log(auth.uid(), 'list_item_added', p_list_type, v_id::text, jsonb_build_object('name', p_name));
  return v_id;
end;
$$;

create or replace function rename_list_item(p_list_type text, p_id uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may rename list items.'; end if;
  if trim(coalesce(p_name, '')) = '' then raise exception 'VALIDATION_ERROR: name is required.'; end if;

  if p_list_type = 'symptom' then update symptoms set name = trim(p_name) where id = p_id;
  elsif p_list_type = 'diagnosis' then update diagnoses set name = trim(p_name) where id = p_id;
  elsif p_list_type = 'test' then update tests set name = trim(p_name) where id = p_id;
  elsif p_list_type = 'medicine' then update medicines set name = trim(p_name) where id = p_id;
  else raise exception 'VALIDATION_ERROR: unknown list type.';
  end if;

  if not found then raise exception 'NOT_FOUND: item not found.'; end if;
  perform write_audit_log(auth.uid(), 'list_item_renamed', p_list_type, p_id::text, jsonb_build_object('name', p_name));
end;
$$;

create or replace function update_test_price(p_id uuid, p_price_per_test numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may set test prices.'; end if;
  if p_price_per_test is not null and p_price_per_test < 0 then raise exception 'VALIDATION_ERROR: price cannot be negative.'; end if;

  update tests set price_per_test = p_price_per_test where id = p_id;
  if not found then raise exception 'NOT_FOUND: test not found.'; end if;
  perform write_audit_log(auth.uid(), 'test_price_updated', 'test', p_id::text, jsonb_build_object('pricePerTest', p_price_per_test));
end;
$$;

create or replace function deactivate_list_item(p_list_type text, p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may deactivate list items.'; end if;

  if p_list_type = 'symptom' then update symptoms set is_active = false where id = p_id;
  elsif p_list_type = 'diagnosis' then update diagnoses set is_active = false where id = p_id;
  elsif p_list_type = 'test' then update tests set is_active = false where id = p_id;
  elsif p_list_type = 'medicine' then update medicines set is_active = false where id = p_id;
  else raise exception 'VALIDATION_ERROR: unknown list type.';
  end if;

  if not found then raise exception 'NOT_FOUND: item not found.'; end if;
  perform write_audit_log(auth.uid(), 'list_item_deactivated', p_list_type, p_id::text, null);
end;
$$;

create or replace function create_medicine(p_name text, p_company text, p_units_per_pack int, p_price_per_unit numeric)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_code text;
  v_count bigint;
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may create medicines.'; end if;
  if trim(coalesce(p_name, '')) = '' then raise exception 'VALIDATION_ERROR: name is required.'; end if;
  if p_units_per_pack <= 0 then raise exception 'VALIDATION_ERROR: units per pack must be positive.'; end if;
  if p_price_per_unit <= 0 then raise exception 'VALIDATION_ERROR: price must be positive.'; end if;

  select count(*) into v_count from medicines;
  v_code := 'MED' || lpad((v_count + 1)::text, 3, '0');

  insert into medicines (code, name, company, units_per_pack, price_per_unit, stock_on_hand)
  values (v_code, trim(p_name), p_company, p_units_per_pack, p_price_per_unit, 0)
  returning id into v_id;

  perform write_audit_log(auth.uid(), 'medicine_created', 'medicine', v_id::text, jsonb_build_object('name', p_name));
  return v_id;
end;
$$;

create or replace function update_settings(p_clinic_name text, p_clinic_address text, p_clinic_phone text, p_default_consultation_fee numeric, p_receipt_footer text)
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
    receipt_footer = coalesce(p_receipt_footer, receipt_footer)
  where id = 1;

  perform write_audit_log(auth.uid(), 'settings_updated', 'settings', 'singleton', null);
end;
$$;

revoke execute on function add_list_item(text, text, numeric) from public, anon;
revoke execute on function rename_list_item(text, uuid, text) from public, anon;
revoke execute on function update_test_price(uuid, numeric) from public, anon;
revoke execute on function deactivate_list_item(text, uuid) from public, anon;
revoke execute on function create_medicine(text, text, int, numeric) from public, anon;
revoke execute on function update_settings(text, text, text, numeric, text) from public, anon;

grant execute on function add_list_item(text, text, numeric) to authenticated;
grant execute on function rename_list_item(text, uuid, text) to authenticated;
grant execute on function update_test_price(uuid, numeric) to authenticated;
grant execute on function deactivate_list_item(text, uuid) to authenticated;
grant execute on function create_medicine(text, text, int, numeric) to authenticated;
grant execute on function update_settings(text, text, text, numeric, text) to authenticated;
