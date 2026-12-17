-- Addendum 11: create_walkin_bill / void_walkin_bill RPCs.
--
-- Addendum 16, item 2: SAFE TO RE-RUN. Both functions are `create or
-- replace`, and the `revoke`/`grant` statements are idempotent.
--
-- *** SUPERSEDED — read before applying ***
-- Addendum 16, item 4: create_walkin_bill's body defined in THIS file is
-- superseded by migration 0020's "create or replace function
-- create_walkin_bill(...)" (added for Addendum 14A's services catalog, then
-- further revised by Addendum 15 item 3's test-line pricing fix). 0020's
-- version is the one that actually runs in the database after both files are
-- applied — this file's own body never executes once 0020 has run.
-- ALWAYS apply 0019 and 0020 back to back, in that order, in the same
-- session — 0020 depends on objects only 0019 half-sets-up (the function
-- signature) and on walkin_services (created in 0020 itself), so applying
-- 0019 alone and stopping leaves create_walkin_bill in its STALE, pre-pricing-
-- fix, pre-services-catalog state. void_walkin_bill, unlike create_walkin_bill,
-- is NOT redefined in 0020 — this file's version of void_walkin_bill is the
-- live one.
--
-- Schema-then-behavior ordering (0018 then this file) mirrors every prior
-- table-migration-then-RPC-migration pair in this project (e.g. 0002/0003
-- then 0006+).
--
-- create_walkin_bill mirrors dispense_visit's (0008/0014/0016) locking,
-- aggregation, and pack-conversion structure line for line, applied to a
-- bill that has no visit at all. Pharmacy/admin only; FORBIDDEN raised
-- before any other validation runs for a doctor/receptionist caller.
--
-- p_lines shape (jsonb array), one of three kinds per element:
--   {"kind":"stock","medicineId":"<uuid>","quantity":<int>,"isPack":<bool>}
--   {"kind":"test","testId":"<uuid>","quantity":<int>}
--   {"kind":"service","serviceId":"<uuid>|null","lineName":"<text, required iff serviceId is null>","unitPrice":<int>,"quantity":<int>}
--
-- Price trust model AS DEFINED IN THIS FILE (stale — see "SUPERSEDED" above
-- for the real, current behavior once 0020 is applied): stock/test line
-- prices are ALWAYS looked up server-side from medicines.price_per_unit /
-- tests.price_per_test (client-sent prices for those kinds are ignored),
-- exactly like dispense_visit already does for medicines. Service line
-- prices are ALWAYS caller-supplied (unitPrice) — whether it's a catalog
-- service (serviceId set, price prefilled-then-possibly-edited by the user)
-- or a custom one-off service (serviceId null, free-text), the human at the
-- keyboard is the source of truth for that price, the same trust model as any
-- other price a staff member types in by hand elsewhere in this system (e.g.
-- adjust_stock's reason, stock_in's price_per_unit). walkin_services.
-- default_price (migration 0020) is only a UI prefill, never re-validated
-- against the submitted line server-side.
-- CORRECTED by 0020 (Addendum 15, item 3): a test line now uses the client-
-- sent unitPrice WHEN one is actually supplied (a real JSON number — an
-- explicit JSON null or a missing field both mean "no override," per
-- Addendum 16 item 5's jsonb_typeof fix), falling back to tests.price_per_test
-- otherwise; if price_per_test is also NULL and no override was sent, 0020
-- raises VALIDATION_ERROR rather than silently defaulting to 0. The "client-
-- sent prices for tests are ignored" sentence above is NOT true in 0020 and
-- must not be read as current behavior.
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
  v_aggregated_qty jsonb := '{}'::jsonb; -- medicine_id (text) -> base units needed, stock lines only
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
begin
  if current_profile_role() not in ('pharmacy', 'admin') then
    raise exception 'FORBIDDEN: only pharmacy/admin may create a walk-in bill.';
  end if;

  -- Idempotency check FIRST, before any validation of the current payload —
  -- a retry with the same key is authoritative over whatever payload arrives
  -- with it; it always returns the original committed bill, never re-runs
  -- validation or touches stock again.
  select b.id, b.walkin_bill_code, b.walkin_total, b.grand_total into v_existing from bills b where b.idempotency_key = p_idempotency_key;
  if found then
    -- return query does NOT exit the function on its own — an explicit
    -- return; is required or execution falls through into the insert below.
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

  -- Pass 1: validate shape + aggregate stock-kind quantities (ascending
  -- medicine id lock order comes in pass 2, same two-pass structure
  -- dispense_visit already uses).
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
    elsif v_kind = 'service' then
      -- This version (0019) only supports custom (free-text) service lines —
      -- the walkin_services catalog doesn't exist yet at this point in the
      -- migration chain. Migration 0020 (Addendum 14A) replaces this whole
      -- function with a catalog-aware version once walkin_services exists.
      if trim(coalesce(v_line->>'lineName', '')) = '' then
        raise exception 'VALIDATION_ERROR: a custom service line needs a name.';
      end if;
      if length(trim(v_line->>'lineName')) > 100 then
        raise exception 'VALIDATION_ERROR: a line name cannot exceed 100 characters.';
      end if;
      v_line_unit_price := (v_line->>'unitPrice')::numeric;
      if v_line_unit_price is null or v_line_unit_price < 0 or v_line_unit_price <> trunc(v_line_unit_price) then
        raise exception 'VALIDATION_ERROR: unit price must be a non-negative integer.';
      end if;
    else
      raise exception 'VALIDATION_ERROR: unknown line kind.';
    end if;
  end loop;

  -- Pass 2: lock + check stock sufficiency for every stock-kind medicine, in
  -- ascending id order — all-or-nothing: the first insufficient medicine
  -- raises, rolling back the whole transaction (nothing written yet at this
  -- point), exactly like dispense_visit.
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

  -- Pass 3: write bill_items + deduct stock (stock lines only) + accumulate
  -- the subtotal, now that every validation/lock has already succeeded.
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
      v_line_unit_price := coalesce(v_test.price_per_test, 0);
      v_line_total := round(v_line_qty * v_line_unit_price, 2);
      insert into bill_items (bill_id, kind, test_id, line_name, quantity_base_units, price_per_unit, line_total, source)
      values (v_bill_id, 'test', v_test.id, v_test.name, v_line_qty, v_line_unit_price, v_line_total, 'walkin');
      v_walkin_subtotal := v_walkin_subtotal + v_line_total;
    elsif v_kind = 'service' then
      v_line_unit_price := (v_line->>'unitPrice')::numeric;
      v_line_name := trim(v_line->>'lineName');
      v_line_total := round(v_line_qty * v_line_unit_price, 2);
      insert into bill_items (bill_id, kind, line_name, quantity_base_units, price_per_unit, line_total, source)
      values (v_bill_id, 'service', v_line_name, v_line_qty, v_line_unit_price, v_line_total, 'walkin');
      v_walkin_subtotal := v_walkin_subtotal + v_line_total;
    end if;
  end loop;

  -- Deduct stock now (separate loop, ascending id order, matches dispense_visit).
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

  perform write_audit_log(auth.uid(), 'walkin_bill_created', 'bill', v_bill_id::text, jsonb_build_object(
    'walkinBillCode', v_bill_code, 'customerName', trim(p_customer_name), 'grandTotal', v_walkin_total
  ));

  -- No WhatsApp reminders are ever scheduled here — there is no insert into
  -- whatsapp_reminders anywhere in this function, by construction (there is
  -- no visit_id to schedule a reminder against).
  return query select v_bill_id, v_bill_code, v_walkin_total, v_walkin_total;
end;
$$;

revoke execute on function create_walkin_bill(text, text, numeric, uuid, jsonb) from public, anon;
grant execute on function create_walkin_bill(text, text, numeric, uuid, jsonb) to authenticated;

-- void_walkin_bill: admin only (pharmacy explicitly excluded). Reverses
-- stock for every stock-kind line via a positive 'adjustment' movement (the
-- existing stock_movements CHECK already requires adjustment rows to carry a
-- reason and a nonzero quantity — reusing 'adjustment' rather than inventing
-- a new movement_type, since "reversal via positive adjustment with a
-- reason" is exactly what that type already means in this schema).
create or replace function void_walkin_bill(p_bill_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_bill bills;
  v_item record;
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

  perform write_audit_log(auth.uid(), 'walkin_bill_voided', 'bill', p_bill_id::text, jsonb_build_object('reason', p_reason, 'walkinBillCode', v_bill.walkin_bill_code));
end;
$$;

revoke execute on function void_walkin_bill(uuid, text) from public, anon;
grant execute on function void_walkin_bill(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Addendum 16, item 2: verification. Expect exactly 1 row each — both
-- functions must exist (create_walkin_bill's argument list here is the
-- STALE pre-0020 signature; apply 0020 immediately after, see the
-- SUPERSEDED note above, before trusting create_walkin_bill's behavior).
-- ---------------------------------------------------------------------------
select proname, pg_get_function_arguments(oid) from pg_proc where proname = 'create_walkin_bill';
select proname, pg_get_function_arguments(oid) from pg_proc where proname = 'void_walkin_bill';
