-- Addendum 21: six new RPCs so the Addendum 17 pending-payments backend can
-- finally be wired to real UI, without ever granting a direct table/RLS read
-- on receivable_entries and without pharmacy ever holding a patient_id/phone.
--
-- SAFE TO RE-RUN: every statement is DROP FUNCTION (exact signature) followed
-- by CREATE FUNCTION, then explicit REVOKE/GRANT — a second paste reproduces
-- the same end state. 0014-0028 are already applied to the live project and
-- are frozen; nothing in this file touches them.
--
-- No table grant or RLS SELECT policy is added to receivable_entries itself —
-- these six functions, plus the existing get_balance/receive_pending_payment/
-- write_off_pending from 0024, remain the only read/write path, per the
-- user's explicit instruction. Every amount shown anywhere in the UI must
-- come from one of these functions' return rows, never re-derived
-- client-side from bill/visit fields.
--
--  - get_visit_medicine_balance(p_visit_id): pharmacy/admin only. Resolves
--    patient_id internally from the visit row and never returns it — the
--    pharmacy browser must never hold a patient_id to pass as an identity.
--  - receive_medicine_payment_for_visit(p_visit_id, p_amount, p_idempotency_key, p_note):
--    pharmacy/admin only, scope 'medicine' only, resolves patient_id
--    internally. Mirrors receive_pending_payment's mandatory-idempotency-key
--    + unique_violation-catch-and-early-return pattern exactly, and takes
--    the SAME advisory lock key ('receivable:medicine:<patient_id>') that
--    receive_pending_payment already takes for scope 'medicine', so the two
--    paths serialize against each other and can't both succeed on a stale
--    balance. The ledger 'payment' row is written with visit_id = NULL
--    (Addendum 22 Fix A) — same as receive_pending_payment's own scope-
--    'medicine' branch — because a medicine payment settles the patient's
--    whole medicine balance, not specifically the visit it happened to be
--    taken on; only the audit_log entry still records which visit it was
--    taken during. A consequence: because the ledger row's visit_id is
--    always NULL, a payment taken this way NEVER shows up in ANY visit's
--    get_visit_ledger_summary/Bill.pending, regardless of which visit it was
--    taken during — those fields describe the ledger state as of billing
--    time, not the patient's current live balance (see
--    get_visit_ledger_summary's own note below).
--  - get_visit_ledger_summary(p_visit_id, p_scope): scope 'charges' ->
--    reception/admin; scope 'medicine' -> pharmacy/admin; doctor FORBIDDEN;
--    any other scope/role combination FORBIDDEN.
--  - get_walkin_ledger_summary(p_bill_id): pharmacy/admin only.
--  - list_receivables(): admin only, one row per identity+scope with any
--    non-zero or ever-active ledger activity.
--  - list_receivable_entries(p_scope, p_patient_id, p_customer_phone): admin
--    only, newest first, limit 200.

-- ---------------------------------------------------------------------------
-- get_visit_medicine_balance
-- ---------------------------------------------------------------------------
drop function if exists get_visit_medicine_balance(uuid);

create or replace function get_visit_medicine_balance(p_visit_id uuid)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_patient_id uuid;
  v_balance numeric;
begin
  if current_profile_role() not in ('pharmacy', 'admin') then
    raise exception 'FORBIDDEN: only pharmacy/admin may read a visit''s medicine balance.';
  end if;

  select patient_id into v_patient_id from visits where id = p_visit_id;
  if v_patient_id is null then raise exception 'NOT_FOUND: visit not found.'; end if;

  select
    coalesce(sum(amount) filter (where entry_type = 'due'), 0)
      - coalesce(sum(amount) filter (where entry_type = 'payment'), 0)
      - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
  into v_balance
  from receivable_entries where patient_id = v_patient_id and scope = 'medicine';

  return coalesce(v_balance, 0);
end;
$$;

revoke execute on function get_visit_medicine_balance(uuid) from public, anon;
grant execute on function get_visit_medicine_balance(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- receive_medicine_payment_for_visit — pharmacy-safe wrapper around the same
-- scope-'medicine' ledger receive_pending_payment already writes to. Never
-- takes or returns patient_id/phone.
-- ---------------------------------------------------------------------------
drop function if exists receive_medicine_payment_for_visit(uuid, numeric, uuid, text);

create or replace function receive_medicine_payment_for_visit(
  p_visit_id uuid,
  p_amount numeric,
  p_idempotency_key uuid,
  p_note text default null
)
returns table (entry_id uuid, new_balance numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_patient_id uuid;
  v_balance numeric;
  v_existing receivable_entries;
  v_entry_id uuid;
begin
  v_role := current_profile_role();
  if v_role not in ('pharmacy', 'admin') then
    raise exception 'FORBIDDEN: only pharmacy/admin may receive a medicine payment.';
  end if;

  if p_idempotency_key is null then
    raise exception 'VALIDATION_ERROR: idempotency key is required.';
  end if;

  select * into v_existing from receivable_entries where idempotency_key = p_idempotency_key;
  if found then
    select
      coalesce(sum(amount) filter (where entry_type = 'due'), 0) - coalesce(sum(amount) filter (where entry_type = 'payment'), 0) - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
    into v_balance
    from receivable_entries where patient_id = v_existing.patient_id and scope = v_existing.scope;
    return query select v_existing.id, v_balance;
    return;
  end if;

  select patient_id into v_patient_id from visits where id = p_visit_id;
  if v_patient_id is null then raise exception 'NOT_FOUND: visit not found.'; end if;

  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'VALIDATION_ERROR: amount must be a positive number with at most 2 decimals.';
  end if;

  -- Same advisory lock key as receive_pending_payment's scope-'medicine'
  -- branch, so the two paths serialize against each other.
  perform pg_advisory_xact_lock(hashtext('receivable:medicine:' || v_patient_id::text));

  select
    coalesce(sum(amount) filter (where entry_type = 'due'), 0) - coalesce(sum(amount) filter (where entry_type = 'payment'), 0) - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
  into v_balance
  from receivable_entries where patient_id = v_patient_id and scope = 'medicine';

  if p_amount > v_balance then
    raise exception 'VALIDATION_ERROR: amount % exceeds the current balance of %.', p_amount, v_balance;
  end if;

  begin
    -- Addendum 22 Fix A: visit_id is NULL on the ledger row itself (matches
    -- receive_pending_payment) — a medicine payment settles the patient's
    -- whole medicine balance, not the visit it happened to be taken on.
    insert into receivable_entries (scope, patient_id, visit_id, entry_type, amount, note, idempotency_key, created_by)
    values ('medicine', v_patient_id, null, 'payment', p_amount, p_note, p_idempotency_key, auth.uid())
    returning id into v_entry_id;
  exception
    when unique_violation then
      select * into v_existing from receivable_entries where idempotency_key = p_idempotency_key;
      select
        coalesce(sum(amount) filter (where entry_type = 'due'), 0) - coalesce(sum(amount) filter (where entry_type = 'payment'), 0) - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0)
      into v_balance
      from receivable_entries where patient_id = v_existing.patient_id and scope = v_existing.scope;
      return query select v_existing.id, v_balance;
      return;
  end;

  perform write_audit_log(auth.uid(), 'pending_payment_received', 'receivable_entries', v_entry_id::text,
    jsonb_build_object('scope', 'medicine', 'amount', p_amount, 'visitId', p_visit_id));

  return query select v_entry_id, v_balance - p_amount;
end;
$$;

revoke execute on function receive_medicine_payment_for_visit(uuid, numeric, uuid, text) from public, anon;
grant execute on function receive_medicine_payment_for_visit(uuid, numeric, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- get_visit_ledger_summary — scope 'charges': reception/admin; scope
-- 'medicine': pharmacy/admin; doctor FORBIDDEN; any other combination
-- FORBIDDEN. Used by receipt/print pages instead of re-deriving totals.
--
-- NOTE (Addendum 22, item 5): this filters strictly by visit_id = p_visit_id,
-- so it reflects this visit's own ledger rows as of billing time, not the
-- patient's current live balance — a medicine payment made later via
-- receive_medicine_payment_for_visit/receive_pending_payment has visit_id
-- NULL and will never appear here, by design. Callers wanting the patient's
-- current outstanding balance must use get_balance, not this function.
-- ---------------------------------------------------------------------------
drop function if exists get_visit_ledger_summary(uuid, text);

create or replace function get_visit_ledger_summary(p_visit_id uuid, p_scope text)
returns table (total_due numeric, total_paid numeric, total_written_off numeric, pending numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_patient_id uuid;
begin
  v_role := current_profile_role();
  if p_scope not in ('charges', 'medicine') then
    raise exception 'VALIDATION_ERROR: scope must be charges or medicine.';
  end if;
  if p_scope = 'charges' and v_role not in ('receptionist', 'admin') then
    raise exception 'FORBIDDEN: only reception/admin may read a charges ledger summary.';
  end if;
  if p_scope = 'medicine' and v_role not in ('pharmacy', 'admin') then
    raise exception 'FORBIDDEN: only pharmacy/admin may read a medicine ledger summary.';
  end if;

  select patient_id into v_patient_id from visits where id = p_visit_id;
  if v_patient_id is null then raise exception 'NOT_FOUND: visit not found.'; end if;

  return query
    select
      coalesce(sum(amount) filter (where entry_type = 'due'), 0) as total_due,
      coalesce(sum(amount) filter (where entry_type = 'payment'), 0) as total_paid,
      coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0) as total_written_off,
      coalesce(sum(amount) filter (where entry_type = 'due'), 0)
        - coalesce(sum(amount) filter (where entry_type = 'payment'), 0)
        - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0) as pending
    from receivable_entries
    where visit_id = p_visit_id and scope = p_scope;
end;
$$;

revoke execute on function get_visit_ledger_summary(uuid, text) from public, anon;
grant execute on function get_visit_ledger_summary(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- get_walkin_ledger_summary — pharmacy/admin only.
-- ---------------------------------------------------------------------------
drop function if exists get_walkin_ledger_summary(uuid);

create or replace function get_walkin_ledger_summary(p_bill_id uuid)
returns table (total_due numeric, total_paid numeric, total_written_off numeric, pending numeric)
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() not in ('pharmacy', 'admin') then
    raise exception 'FORBIDDEN: only pharmacy/admin may read a walk-in ledger summary.';
  end if;

  if not exists (select 1 from bills where id = p_bill_id) then
    raise exception 'NOT_FOUND: bill not found.';
  end if;

  return query
    select
      coalesce(sum(amount) filter (where entry_type = 'due'), 0) as total_due,
      coalesce(sum(amount) filter (where entry_type = 'payment'), 0) as total_paid,
      coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0) as total_written_off,
      coalesce(sum(amount) filter (where entry_type = 'due'), 0)
        - coalesce(sum(amount) filter (where entry_type = 'payment'), 0)
        - coalesce(sum(amount) filter (where entry_type = 'writeoff'), 0) as pending
    from receivable_entries
    where bill_id = p_bill_id and scope = 'walkin';
end;
$$;

revoke execute on function get_walkin_ledger_summary(uuid) from public, anon;
grant execute on function get_walkin_ledger_summary(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- list_receivables — admin only. One row per identity+scope that currently
-- has a non-zero balance, newest activity first.
-- ---------------------------------------------------------------------------
drop function if exists list_receivables();

create or replace function list_receivables()
returns table (
  scope text,
  display_name text,
  balance numeric,
  last_activity_at timestamptz,
  patient_id uuid,
  customer_phone text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then
    raise exception 'FORBIDDEN: only admin may list receivables.';
  end if;

  return query
    with grouped as (
      select
        re.scope,
        re.patient_id,
        re.customer_phone,
        max(re.customer_name) as customer_name,
        coalesce(sum(re.amount) filter (where re.entry_type = 'due'), 0)
          - coalesce(sum(re.amount) filter (where re.entry_type = 'payment'), 0)
          - coalesce(sum(re.amount) filter (where re.entry_type = 'writeoff'), 0) as balance,
        max(re.created_at) as last_activity_at
      from receivable_entries re
      group by re.scope, re.patient_id, re.customer_phone
    )
    select
      g.scope,
      -- Addendum 22 Fix B: walk-in rows use receivable_entries' own
      -- customer_name (written at payment-creation time), not patients,
      -- since a walk-in identity has no patients row at all.
      case
        when g.scope = 'walkin' then coalesce(g.customer_name, g.customer_phone, 'Unknown')
        else coalesce(p.full_name, 'Unknown')
      end as display_name,
      g.balance,
      g.last_activity_at,
      g.patient_id,
      g.customer_phone
    from grouped g
    left join patients p on p.id = g.patient_id
    where g.balance > 0
    order by g.last_activity_at desc;
end;
$$;

revoke execute on function list_receivables() from public, anon;
grant execute on function list_receivables() to authenticated;

-- ---------------------------------------------------------------------------
-- list_receivable_entries — admin only, newest first, limit 200.
-- ---------------------------------------------------------------------------
drop function if exists list_receivable_entries(text, uuid, text);

create or replace function list_receivable_entries(
  p_scope text,
  p_patient_id uuid default null,
  p_customer_phone text default null
)
returns table (created_at timestamptz, entry_type text, amount numeric, note text, created_by_name text)
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then
    raise exception 'FORBIDDEN: only admin may list receivable entries.';
  end if;

  if p_scope not in ('charges', 'medicine', 'walkin') then
    raise exception 'VALIDATION_ERROR: unknown scope.';
  end if;
  if (p_patient_id is null) = (p_customer_phone is null) then
    raise exception 'VALIDATION_ERROR: supply exactly one of patient_id or customer_phone.';
  end if;

  return query
    select re.created_at, re.entry_type, re.amount, re.note, coalesce(u.full_name, 'Unknown') as created_by_name
    from receivable_entries re
    left join profiles u on u.id = re.created_by
    where re.scope = p_scope
      and (
        (p_patient_id is not null and re.patient_id = p_patient_id)
        or (p_customer_phone is not null and re.customer_phone = p_customer_phone)
      )
    order by re.created_at desc
    limit 200;
end;
$$;

revoke execute on function list_receivable_entries(text, uuid, text) from public, anon;
grant execute on function list_receivable_entries(text, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Verification: expect 6 rows, one per new function name below.
-- ---------------------------------------------------------------------------
select proname, pg_get_function_arguments(oid)
from pg_proc
where proname in (
  'get_visit_medicine_balance', 'receive_medicine_payment_for_visit',
  'get_visit_ledger_summary', 'get_walkin_ledger_summary',
  'list_receivables', 'list_receivable_entries'
)
order by proname;
