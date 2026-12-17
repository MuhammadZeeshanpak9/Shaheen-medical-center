-- Addendum 17, Part B: mark_patient_history_viewed — writes exactly one
-- audit_log row of action 'patient_history_viewed' per panel OPEN. This is
-- deliberately a separate RPC from get_patient_history (migration 0025)
-- rather than a side effect baked into that function, because
-- get_patient_history is also called for pagination ("show more" via
-- p_before) — if the audit write lived inside it, every page fetch would
-- log a new row, violating "once per open, not per scroll". The client
-- calls this once when the panel is opened, and get_patient_history as
-- many times as needed for the initial load + pagination.
--
-- SAFE TO RE-RUN: yes. Pure `create or replace function` + idempotent
-- grant/revoke statements. Paste this whole file into the SQL Editor as one
-- query; running it twice is a no-op the second time.

drop function if exists mark_patient_history_viewed(uuid);

create or replace function mark_patient_history_viewed(p_patient_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() not in ('doctor', 'admin') then
    raise exception 'FORBIDDEN: only a doctor or admin may view patient history.';
  end if;

  if p_patient_id is null then
    raise exception 'VALIDATION_ERROR: p_patient_id is required.';
  end if;

  perform write_audit_log(auth.uid(), 'patient_history_viewed', 'patient', p_patient_id::text, null);
end;
$$;

revoke execute on function mark_patient_history_viewed(uuid) from public, anon;
grant execute on function mark_patient_history_viewed(uuid) to authenticated;

-- Verification SELECT — expect one row for the function with the argument
-- list: "p_patient_id uuid".
select proname, pg_get_function_arguments(oid) as args
from pg_proc
where proname = 'mark_patient_history_viewed';
