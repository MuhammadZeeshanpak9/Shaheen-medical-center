-- Addendum 14A: walkin_services catalog, admin-managed. Pharmacy's walk-in
-- "Service" line mode becomes: type-ahead over this active catalog (price
-- prefilled, editable per bill — the bill line is always the source of
-- truth for the price it actually charged, see create_walkin_bill's header
-- comment in 0019) plus a "Custom service" free-text fallback.
--
-- Addendum 16, item 2: NOT SAFE TO RE-RUN. `create table walkin_services`
-- and the deferred `alter table bill_items add column service_id` will fail
-- on a second paste. The `create or replace function create_walkin_bill`
-- and every admin RPC in this file (create/rename/reprice/deactivate/
-- reactivate_walkin_service) ARE individually idempotent. Apply once.
-- Must be applied immediately after 0019 — see 0019's own SUPERSEDED note.

create table walkin_services (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  name_lower text generated always as (lower(name)) stored,
  default_price numeric not null check (default_price >= 0 and default_price = trunc(default_price)),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Case-insensitive uniqueness via a generated lowercase column + unique
-- index — a CHECK alone cannot enforce uniqueness across rows; this mirrors
-- profiles.username's lowercase-enforcement intent but needs a real unique
-- index for the cross-row guarantee.
create unique index uq_walkin_services_name_lower on walkin_services(name_lower);

alter table walkin_services enable row level security;

-- Pharmacy sees only active services; admin sees all (active + inactive) so
-- the admin management UI can show/reactivate deactivated ones — same
-- "admin sees history, others see only the live state" precedent as the
-- symptoms/diagnoses/tests lists.
create policy walkin_services_select on walkin_services
  for select
  using (
    current_profile_role() = 'admin'
    or (current_profile_role() = 'pharmacy' and is_active)
  );

revoke insert, update, delete on walkin_services from authenticated;
grant select on walkin_services to authenticated;

-- Now that walkin_services exists, add the deferred FK from bill_items and
-- extend the kind-shape CHECK so a service line's service_id may be either
-- set (catalog) or null (custom one-off) — both are valid for kind='service'.
alter table bill_items add column service_id uuid references walkin_services(id);
alter table bill_items drop constraint bill_items_kind_shape;
alter table bill_items add constraint bill_items_kind_shape check (
  (kind = 'stock' and medicine_id is not null and test_id is null and service_id is null)
  or
  (kind = 'test' and test_id is not null and medicine_id is null and service_id is null)
  or
  (kind = 'service' and medicine_id is null and test_id is null)
);

-- ---------------------------------------------------------------------------
-- Admin-only CRUD RPCs, one per addendum-named action, same granularity as
-- the existing list-item RPCs (migration 0010) but on their own table.
-- ---------------------------------------------------------------------------
create or replace function create_walkin_service(p_name text, p_default_price numeric)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may create walk-in services.'; end if;
  if trim(coalesce(p_name, '')) = '' or length(trim(p_name)) > 100 then
    raise exception 'VALIDATION_ERROR: name must be 1-100 characters.';
  end if;
  if p_default_price is null or p_default_price < 0 or p_default_price <> trunc(p_default_price) then
    raise exception 'VALIDATION_ERROR: price must be a non-negative integer.';
  end if;
  if exists (select 1 from walkin_services where name_lower = lower(trim(p_name))) then
    raise exception 'VALIDATION_ERROR: a service with this name already exists.';
  end if;

  insert into walkin_services (name, default_price) values (trim(p_name), p_default_price) returning id into v_id;
  perform write_audit_log(auth.uid(), 'walkin_service_created', 'walkin_service', v_id::text, jsonb_build_object('name', trim(p_name), 'defaultPrice', p_default_price));
  return v_id;
end;
$$;

create or replace function rename_walkin_service(p_id uuid, p_name text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may rename walk-in services.'; end if;
  if trim(coalesce(p_name, '')) = '' or length(trim(p_name)) > 100 then
    raise exception 'VALIDATION_ERROR: name must be 1-100 characters.';
  end if;
  if exists (select 1 from walkin_services where name_lower = lower(trim(p_name)) and id <> p_id) then
    raise exception 'VALIDATION_ERROR: a service with this name already exists.';
  end if;

  update walkin_services set name = trim(p_name), updated_at = now() where id = p_id;
  if not found then raise exception 'NOT_FOUND: service not found.'; end if;
  perform write_audit_log(auth.uid(), 'walkin_service_renamed', 'walkin_service', p_id::text, jsonb_build_object('name', trim(p_name)));
end;
$$;

create or replace function reprice_walkin_service(p_id uuid, p_new_price numeric)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old_price numeric;
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may reprice walk-in services.'; end if;
  if p_new_price is null or p_new_price < 0 or p_new_price <> trunc(p_new_price) then
    raise exception 'VALIDATION_ERROR: price must be a non-negative integer.';
  end if;

  select default_price into v_old_price from walkin_services where id = p_id;
  if not found then raise exception 'NOT_FOUND: service not found.'; end if;

  update walkin_services set default_price = p_new_price, updated_at = now() where id = p_id;

  -- Audit records original vs entered price only when they differ (Addendum
  -- 14A) — a no-op reprice to the same value has nothing to log.
  if v_old_price is distinct from p_new_price then
    perform write_audit_log(auth.uid(), 'walkin_service_repriced', 'walkin_service', p_id::text, jsonb_build_object('oldPrice', v_old_price, 'newPrice', p_new_price));
  end if;
end;
$$;

create or replace function deactivate_walkin_service(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may deactivate walk-in services.'; end if;
  update walkin_services set is_active = false, updated_at = now() where id = p_id;
  if not found then raise exception 'NOT_FOUND: service not found.'; end if;
  perform write_audit_log(auth.uid(), 'walkin_service_deactivated', 'walkin_service', p_id::text, null);
end;
$$;

create or replace function reactivate_walkin_service(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may reactivate walk-in services.'; end if;
  update walkin_services set is_active = true, updated_at = now() where id = p_id;
  if not found then raise exception 'NOT_FOUND: service not found.'; end if;
  perform write_audit_log(auth.uid(), 'walkin_service_reactivated', 'walkin_service', p_id::text, null);
end;
$$;

revoke execute on function create_walkin_service(text, numeric) from public, anon, authenticated;
revoke execute on function rename_walkin_service(uuid, text) from public, anon, authenticated;
revoke execute on function reprice_walkin_service(uuid, numeric) from public, anon, authenticated;
revoke execute on function deactivate_walkin_service(uuid) from public, anon, authenticated;
revoke execute on function reactivate_walkin_service(uuid) from public, anon, authenticated;

grant execute on function create_walkin_service(text, numeric) to authenticated;
grant execute on function rename_walkin_service(uuid, text) to authenticated;
grant execute on function reprice_walkin_service(uuid, numeric) to authenticated;
grant execute on function deactivate_walkin_service(uuid) to authenticated;
grant execute on function reactivate_walkin_service(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Replace create_walkin_bill (0019) with a catalog-aware version: a service
-- line may now reference an active walkin_services row (serviceId set,
-- price prefilled by the client from default_price but always re-sent as
-- unitPrice — the server never re-derives it, see 0019's header comment on
-- the price trust model) or remain a custom free-text line (serviceId null).
--
-- Addendum 15 fixes folded into this same replace (this is the LIVE version
-- of the function — 0019's body is superseded):
--   item 3: a test-kind line now uses the caller-supplied unitPrice when one
--     is sent (validated as a non-negative integer), falling back to
--     tests.price_per_test only when no override is sent. If the master
--     price is NULL and no override was sent, raise VALIDATION_ERROR with an
--     explicit message instead of silently billing Rs 0. When an entered
--     price differs from the master price, both are recorded in this bill's
--     walkin_bill_created audit_log details (testPriceOverrides array).
--   item 4a: p_idempotency_key IS NULL now raises VALIDATION_ERROR — a null
--     key would otherwise silently disable duplicate-send protection
--     entirely (the `where idempotency_key = null` pre-check never matches
--     anything, so every null-keyed call would look "new").
--   item 4b: a genuine concurrent duplicate that races past the pre-check
--     above and hits the UNIQUE index on idempotency_key at insert time is
--     now caught (unique_violation, SQLSTATE 23505) and handled by
--     re-selecting and returning the row the other transaction committed,
--     instead of letting the raw constraint violation propagate as an
--     unhandled error to the caller.
--   item 4c: walkin_bill_created audit details now also carry lineCount and
--     the discount/total figures under the exact names the addendum asked
--     for (walkinSubtotal, discountPercent, discountAmount, total), in
--     addition to the walkinBillCode/customerName already recorded.
-- ---------------------------------------------------------------------------
create or replace function create_walkin_bill(
  p_customer_name text,
  p_customer_phone text,
  p_discount_percent numeric,
  p_idempotency_key uuid,
  p_lines jsonb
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
begin
  if current_profile_role() not in ('pharmacy', 'admin') then
    raise exception 'FORBIDDEN: only pharmacy/admin may create a walk-in bill.';
  end if;

  -- Addendum 15, item 4a: a NULL key would make the "select ... where
  -- idempotency_key = p_idempotency_key" pre-check below never match
  -- anything (NULL = NULL is never true in SQL), silently disabling replay
  -- protection for that call — reject it outright instead.
  if p_idempotency_key is null then
    raise exception 'VALIDATION_ERROR: idempotency key is required.';
  end if;

  select b.id, b.walkin_bill_code, b.walkin_total, b.grand_total into v_existing from bills b where b.idempotency_key = p_idempotency_key;
  if found then
    -- return query does NOT exit the function on its own (unlike a bare
    -- return) — an explicit `return;` is required, or execution falls
    -- through into validation/insert below and double-creates the bill.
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

      -- Addendum 15, item 3: a client-sent unitPrice (if present) must be a
      -- non-negative integer, same shape as a service line's price. If the
      -- client sent no override AND the test has no master price, there is
      -- no price to bill at all — reject explicitly rather than falling
      -- through to a silent Rs 0 charge.
      --
      -- Addendum 16, item 5: jsonb_typeof(...) = 'number' is the only correct
      -- "was a real override supplied" test. `v_line->'unitPrice' is not
      -- null` is WRONG for this: a jsonb scalar holding the JSON literal
      -- `null` (e.g. {"unitPrice": null}) is itself a non-SQL-NULL *value*,
      -- so that check is true even when the client sent an explicit null —
      -- then `(v_line->>'unitPrice')::numeric` silently produces SQL NULL,
      -- which slips past the `< 0` range check (NULL compares to neither
      -- true nor false) and would insert a NULL price. A missing key and an
      -- explicit JSON null must both mean the same thing: "no override" —
      -- jsonb_typeof returns NULL for a missing key and the text 'null' for
      -- an explicit JSON null, so checking specifically for 'number' handles
      -- both correctly in one test, and also rejects a string like "50".
      if jsonb_typeof(v_line->'unitPrice') = 'number' then
        v_test_price_override := (v_line->>'unitPrice')::numeric;
        if v_test_price_override < 0 or v_test_price_override <> trunc(v_test_price_override) then
          raise exception 'VALIDATION_ERROR: unit price must be a non-negative integer.';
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
      if v_line_unit_price is null or v_line_unit_price < 0 or v_line_unit_price <> trunc(v_line_unit_price) then
        raise exception 'VALIDATION_ERROR: unit price must be a non-negative integer.';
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

  -- Addendum 15, item 4b: the "check first" idempotency read above only
  -- prevents the common case — it cannot stop a genuine race where two
  -- concurrent calls with the SAME key both pass that check before either
  -- commits. The UNIQUE constraint on idempotency_key is the real guarantee
  -- against a double-create in that race; without this handler, the second
  -- transaction's insert would raise an unhandled unique_violation straight
  -- to the caller instead of returning the bill the other transaction made.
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

      -- Addendum 15, item 3: use the caller-supplied override when sent,
      -- else the master price (already guaranteed non-null at this point —
      -- pass 1 rejected the "no override and no master price" case). Record
      -- both prices when they differ, to surface in this bill's audit row.
      --
      -- Addendum 16, item 5: same jsonb_typeof(...) = 'number' fix as pass 1
      -- above — an explicit JSON null must fall through to the master price,
      -- not produce a NULL price_per_unit on the inserted bill_items row.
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

  update bills set
    walkin_subtotal = v_walkin_subtotal,
    walkin_discount_amount = v_discount_amount,
    walkin_total = v_walkin_total,
    grand_total = v_walkin_total
  where id = v_bill_id;

  -- Addendum 15, item 4c: the full set of fields the addendum asks for —
  -- walkinBillCode, customerName, line count, walkinSubtotal, discountPercent,
  -- discountAmount, total — plus testPriceOverrides (item 3) when any test
  -- line's entered price differed from its master price.
  select count(*) into v_line_count from jsonb_array_elements(p_lines);
  perform write_audit_log(auth.uid(), 'walkin_bill_created', 'bill', v_bill_id::text, jsonb_build_object(
    'walkinBillCode', v_bill_code,
    'customerName', trim(p_customer_name),
    'lineCount', v_line_count,
    'walkinSubtotal', v_walkin_subtotal,
    'discountPercent', p_discount_percent,
    'discountAmount', v_discount_amount,
    'total', v_walkin_total,
    'testPriceOverrides', v_test_overrides
  ));

  return query select v_bill_id, v_bill_code, v_walkin_total, v_walkin_total;
end;
$$;

-- Grants unchanged from 0019 (create or replace keeps the existing grant),
-- but repeat explicitly for clarity/auditability of this migration on its own.
revoke execute on function create_walkin_bill(text, text, numeric, uuid, jsonb) from public, anon;
grant execute on function create_walkin_bill(text, text, numeric, uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Addendum 16, item 2: verification. Expect exactly 1 row (walkin_services
-- exists). Expect the second query to return create_walkin_bill's CURRENT
-- (post-0020) argument list — this is the one that actually runs now,
-- superseding 0019's.
-- ---------------------------------------------------------------------------
select table_name from information_schema.tables where table_name = 'walkin_services';
select proname, pg_get_function_arguments(oid) from pg_proc where proname = 'create_walkin_bill';
