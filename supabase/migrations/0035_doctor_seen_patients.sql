-- Addendum 23, Phase 2, Stage 4: list_doctor_seen_patients — backs the
-- doctor portal's new "Seen patients" tab (a patient appears here once the
-- doctor has at least one FINISHED visit with them).
--
-- Design notes (read before modifying):
--   - "Seen" = at least one visit with this doctor in status ('prescribed',
--     'dispensed') — the same "finished" definition used by
--     get_patient_history (migration 0025) and doctor_visit_stats
--     (migration 0027). A waiting/in_consultation visit never counts.
--   - Role scoping matches doctor_visit_stats' precedent (migration 0027),
--     NOT get_patient_history's (migration 0025): get_patient_history lets
--     any doctor read any patient's history once a patient id is already
--     known (the detail view, reused unmodified by this stage), but THIS
--     function is the one deciding which patient ids a doctor may discover
--     in the first place — unlike the detail view, there is no legitimate
--     reason for a doctor to enumerate another doctor's patients here. A
--     doctor caller is therefore forced onto their own auth.uid(), exactly
--     like doctor_visit_stats forces p_doctor_id to auth.uid() for a doctor
--     caller; admin may pass any doctor id, or null for every doctor's seen
--     patients combined (useful for an eventual admin-side view).
--   - Returns one row per (patient, doctor) pair the caller is allowed to
--     see — a patient seen by two different doctors appears once per
--     doctor, each row correctly scoped to that doctor's own finished
--     visits only (never counting the other doctor's visits toward
--     last_visit_at or visit_count).
--   - Opening a patient from the resulting list still goes through
--     get_patient_history (migration 0025) for the actual visit history —
--     this function only returns enough to populate the list row itself.
--   - NEVER selects consultation_fee, bills, receipt_number, or any money
--     column — true by construction (the SELECT list below never
--     references them), same invariant as get_patient_history.
--   - SECURITY DEFINER with a fixed search_path, same pattern as every
--     other RPC in this schema.
--
-- SAFE TO RE-RUN: yes. Pure `create or replace function` + idempotent
-- grant/revoke statements. Paste this whole file into the SQL Editor as one
-- query; running it twice is a no-op the second time.

drop function if exists list_doctor_seen_patients(uuid);

create or replace function list_doctor_seen_patients(p_doctor_id uuid default null)
returns table (
  patient_id uuid,
  patient_code text,
  patient_name text,
  patient_phone_display text,
  doctor_id uuid,
  last_visit_at timestamptz,
  visit_count bigint
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role staff_role;
  v_doctor_id uuid;
begin
  v_role := current_profile_role();
  if v_role not in ('doctor', 'admin') then
    raise exception 'FORBIDDEN: only a doctor or admin may list seen patients.';
  end if;

  if v_role = 'doctor' then
    v_doctor_id := auth.uid();
  else
    v_doctor_id := p_doctor_id;
  end if;

  return query
  select
    p.id,
    p.patient_code,
    p.full_name,
    p.phone_display,
    v.doctor_id,
    max(v.prescribed_at) as last_visit_at,
    count(*) as visit_count
  from visits v
  join patients p on p.id = v.patient_id
  where v.status in ('prescribed', 'dispensed')
    and (v_doctor_id is null or v.doctor_id = v_doctor_id)
  group by p.id, p.patient_code, p.full_name, p.phone_display, v.doctor_id
  order by max(v.prescribed_at) desc;
end;
$$;

revoke execute on function list_doctor_seen_patients(uuid) from public, anon;
grant execute on function list_doctor_seen_patients(uuid) to authenticated;

-- Verification SELECT — expect one row for the function with the argument
-- list: "p_doctor_id uuid DEFAULT NULL::uuid".
select proname, pg_get_function_arguments(oid) as args
from pg_proc
where proname = 'list_doctor_seen_patients';
