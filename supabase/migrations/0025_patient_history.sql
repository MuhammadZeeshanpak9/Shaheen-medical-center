-- Addendum 17, Part B: get_patient_history — lets a doctor (any doctor, not
-- just the one who treated a given visit) see a patient's past FINISHED
-- visits from inside the consultation screen.
--
-- SAFE TO RE-RUN: yes. Pure `create or replace function` + idempotent
-- grant/revoke statements. Paste this whole file into the SQL Editor as one
-- query; running it twice is a no-op the second time.
--
-- Design notes (read before modifying):
--   - "Finished" = status in ('prescribed','dispensed'). A `waiting`/
--     `in_consultation` visit can never match that filter, so "excluding the
--     visit currently open" is already satisfied by the status filter alone
--     — there is no separate "exclude this one visit_id" parameter.
--   - This schema has no separate "clinical signs" concept distinct from
--     `symptoms` — visit_symptoms is the only such table, so "symptoms and
--     clinical signs" in the addendum's text collapses to one field here.
--   - `visits` has no dedicated "doctor notes" column, only `vitals jsonb` —
--     returning a fabricated notes field would be returning data that does
--     not exist. Omitted.
--   - `visit_medicines.instructions` is the one free-text field that already
--     covers dose/frequency/duration together; there are no separate columns
--     for those three in this schema, so this function returns what actually
--     exists (medicine name + quantity + instructions), not invented columns.
--   - NEVER selects consultation_fee, bills, receipt_number, or any money
--     column — true by construction (the SELECT list below never references
--     them), not by a later filter.
--   - SECURITY DEFINER with a fixed search_path, same pattern as
--     is_pharmacy_visible_visit() (migration 0017) — a role check inside
--     decides who may call it; it does not widen any base-table RLS policy.

drop function if exists get_patient_history(uuid, int, timestamptz);

create or replace function get_patient_history(
  p_patient_id uuid,
  p_limit int default 20,
  p_before timestamptz default null
)
returns table (
  visit_id uuid,
  visit_date timestamptz,
  doctor_name text,
  vitals jsonb,
  symptoms text[],
  diagnoses text[],
  medicines jsonb,
  tests text[]
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() not in ('doctor', 'admin') then
    raise exception 'FORBIDDEN: only a doctor or admin may read patient history.';
  end if;

  if p_patient_id is null then
    raise exception 'VALIDATION_ERROR: p_patient_id is required.';
  end if;

  -- Addendum 20, item 4b: clamp rather than reject — a caller passing 0,
  -- a negative number, or something absurdly large gets a sane page size
  -- instead of an error.
  p_limit := greatest(1, least(coalesce(p_limit, 20), 50));

  return query
  select
    v.id,
    v.prescribed_at,
    p.full_name,
    v.vitals,
    coalesce((select array_agg(s.name order by s.name) from visit_symptoms vs join symptoms s on s.id = vs.symptom_id where vs.visit_id = v.id), '{}'),
    coalesce((select array_agg(d.name order by d.name) from visit_diagnoses vd join diagnoses d on d.id = vd.diagnosis_id where vd.visit_id = v.id), '{}'),
    coalesce(
      (select jsonb_agg(jsonb_build_object(
          'name', coalesce(m.name, vm.custom_text),
          'quantity', vm.quantity,
          'isPack', vm.is_pack,
          'instructions', vm.instructions
        ))
       from visit_medicines vm left join medicines m on m.id = vm.medicine_id
       where vm.visit_id = v.id),
      '[]'::jsonb
    ),
    coalesce((select array_agg(t.name order by t.name) from visit_tests vt join tests t on t.id = vt.test_id where vt.visit_id = v.id), '{}')
  from visits v
  join profiles p on p.id = v.doctor_id
  where v.patient_id = p_patient_id
    and v.status in ('prescribed', 'dispensed')
    and (p_before is null or v.prescribed_at < p_before)
  order by v.prescribed_at desc
  limit p_limit;
end;
$$;

revoke execute on function get_patient_history(uuid, int, timestamptz) from public, anon;
grant execute on function get_patient_history(uuid, int, timestamptz) to authenticated;

-- Verification SELECT — expect one row for the function with the argument
-- list: "p_patient_id uuid, p_limit integer DEFAULT 20, p_before timestamp
-- with time zone DEFAULT NULL::timestamp with time zone".
select proname, pg_get_function_arguments(oid) as args
from pg_proc
where proname = 'get_patient_history';
