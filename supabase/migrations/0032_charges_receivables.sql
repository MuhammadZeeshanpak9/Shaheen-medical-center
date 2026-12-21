-- Addendum 23, Stage 2.2: reception+admin RPC listing every patient with a
-- live, outstanding CHARGES-scope balance ("Awaiting payment" tab). Never
-- 'medicine'/'walkin' scope — this is strictly the consultation-fee/charges
-- ledger that reception owns, same isolation as get_balance/receive_pending_
-- payment's scope filtering. Patient-level, not visit-level: the ledger is
-- already keyed by (patient_id, scope), per Addendum 17/21's design — this
-- RPC just groups and filters it the same way list_receivables (0029) does,
-- but scoped to 'charges' only and open to reception, not just admin.
--
-- SAFE TO RE-RUN: DROP FUNCTION (exact signature) then CREATE, then explicit
-- REVOKE/GRANT — a second paste reproduces the same end state. Migrations
-- 0001-0031 are already applied and frozen; nothing in this file touches
-- them.

drop function if exists list_charges_receivables();

create or replace function list_charges_receivables()
returns table (
  patient_id uuid,
  patient_name text,
  patient_code text,
  phone_display text,
  balance numeric,
  last_visit_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() not in ('receptionist', 'admin') then
    raise exception 'FORBIDDEN: only reception/admin may list charges receivables.';
  end if;

  return query
    with balances as (
      select
        re.patient_id,
        coalesce(sum(re.amount) filter (where re.entry_type = 'due'), 0)
          - coalesce(sum(re.amount) filter (where re.entry_type = 'payment'), 0)
          - coalesce(sum(re.amount) filter (where re.entry_type = 'writeoff'), 0) as balance
      from receivable_entries re
      where re.scope = 'charges' and re.patient_id is not null
      group by re.patient_id
    ),
    last_visit as (
      select v.patient_id, max(v.created_at) as last_visit_at
      from visits v
      group by v.patient_id
    )
    select
      p.id as patient_id,
      p.full_name as patient_name,
      p.patient_code,
      p.phone_display,
      b.balance,
      lv.last_visit_at
    from balances b
    join patients p on p.id = b.patient_id
    left join last_visit lv on lv.patient_id = b.patient_id
    where b.balance > 0
    order by lv.last_visit_at desc nulls last
    limit 200;
end;
$$;

revoke execute on function list_charges_receivables() from public, anon;
grant execute on function list_charges_receivables() to authenticated;

-- ---------------------------------------------------------------------------
-- Verification: expect exactly 1 row, "list_charges_receivables", with an
-- empty argument list.
-- ---------------------------------------------------------------------------
select proname, pg_get_function_arguments(oid)
from pg_proc
where proname = 'list_charges_receivables';
