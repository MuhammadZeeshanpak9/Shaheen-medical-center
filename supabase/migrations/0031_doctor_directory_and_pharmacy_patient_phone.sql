-- Addendum 23, Phase 1, Stage 1.1/1.2b (amendments C/G5): fixes two confirmed
-- RLS gaps found during the user's first hands-on test of the real app.
--
-- SAFE TO RE-RUN: DROP FUNCTION/VIEW (exact signature) then CREATE, then
-- explicit REVOKE/GRANT — a second paste reproduces the same end state.
-- Migrations 0001-0030 are already applied and FROZEN; nothing here touches
-- them (pharmacy_patient_view is dropped and recreated, which 0017 already
-- established as the correct way to change this specific view's shape).
--
--  - list_doctors(p_include_inactive): admin/receptionist/doctor only,
--    pharmacy FORBIDDEN. Replaces supabaseAdapter.getActiveDoctors' direct
--    `profiles` query, which silently returned an empty list for a
--    receptionist/doctor caller — profiles_select_own_or_admin (0011) only
--    allows a caller to read its own row or every row as admin. Two modes:
--    default (active-only, for a doctor-selection dropdown) and
--    p_include_inactive = true (for resolving a doctor's name on an EXISTING
--    visit, so a since-deactivated doctor still shows a name instead of "-").
--    Returns only id/full_name/designation/is_active — nothing else from
--    profiles (no username, no role column beyond the implicit doctor filter).
--  - pharmacy_patient_view: adds `phone` to the column list (Amendment C —
--    the user's own explicit decision that pharmacy may see a patient's
--    phone number on screen, never age/gender/address, and never on the
--    thermal receipt). Every other security property is unchanged from
--    0017's version: security_barrier, non-invoker, owner postgres, revoked
--    from anon/public, granted to authenticated, role-gated to
--    pharmacy/admin, same "has a prescribed or dispensed visit" filter.

-- ---------------------------------------------------------------------------
-- list_doctors
-- ---------------------------------------------------------------------------
drop function if exists list_doctors(boolean);

create or replace function list_doctors(p_include_inactive boolean default false)
returns table (id uuid, full_name text, designation text, is_active boolean)
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() not in ('admin', 'receptionist', 'doctor') then
    raise exception 'FORBIDDEN: only admin/receptionist/doctor may list doctors.';
  end if;

  return query
    select p.id, p.full_name, p.designation, p.is_active
    from profiles p
    where p.role = 'doctor'
      and (p_include_inactive or p.is_active)
    order by p.full_name;
end;
$$;

revoke execute on function list_doctors(boolean) from public, anon;
grant execute on function list_doctors(boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- pharmacy_patient_view: add phone (Amendment C)
-- ---------------------------------------------------------------------------
drop view if exists pharmacy_patient_view;

create view pharmacy_patient_view with (security_invoker = false, security_barrier = true) as
  select p.id, p.patient_code, p.full_name, p.phone
  from patients p
  where current_profile_role() in ('pharmacy', 'admin')
    and exists (
      select 1 from visits v
      where v.patient_id = p.id
        and (v.status = 'prescribed' or v.status = 'dispensed')
    );
alter view pharmacy_patient_view owner to postgres;
revoke all on pharmacy_patient_view from anon, public;
grant select on pharmacy_patient_view to authenticated;

-- ---------------------------------------------------------------------------
-- Verification: expect list_doctors(boolean) to appear once below, and
-- pharmacy_patient_view's column list to include phone as its 4th column.
-- ---------------------------------------------------------------------------
select proname, pg_get_function_arguments(oid)
from pg_proc
where proname = 'list_doctors';

select column_name, ordinal_position
from information_schema.columns
where table_name = 'pharmacy_patient_view'
order by ordinal_position;
