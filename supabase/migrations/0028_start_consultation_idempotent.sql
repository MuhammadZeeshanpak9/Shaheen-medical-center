-- Addendum 19, item 1: start_consultation must tolerate a legitimate re-entry.
--
-- BUG (confirmed): the version of start_consultation shipped in
-- 0006_rpcs_visits.sql raises INVALID_TRANSITION whenever the visit is not
-- 'waiting' at the moment of the call -- including when it is already
-- 'in_consultation' for the SAME calling doctor. That status is reached by
-- calling this exact function, so a second call on an already-started visit
-- (a double click, React StrictMode's double-invoke of effects in dev, a
-- page refresh, or a doctor simply re-opening a visit they already started)
-- always failed with "cannot move visit from in_consultation to
-- in_consultation" even though nothing is actually wrong.
--
-- FIX: a call on a visit already 'in_consultation' AND assigned to the
-- calling doctor is now a successful no-op -- returns normally, writes no
-- second audit row, changes nothing. Every other case is unchanged:
--   - non-doctor caller: FORBIDDEN (checked first, as before).
--   - visit belongs to a different doctor: FORBIDDEN, even if that visit is
--     already 'in_consultation' -- the no-op path requires an ownership
--     match, so another doctor's in-progress visit is still not yours to
--     silently "succeed" against.
--   - 'waiting' -> 'in_consultation': unchanged, writes the 'visit_started'
--     audit row exactly as before.
--   - any other status ('prescribed', 'dispensed', 'cancelled'): unchanged,
--     still raises INVALID_TRANSITION with the same message shape.
--
-- SAFE TO RE-RUN: yes. Pure `create or replace function` + idempotent
-- grant/revoke statements. Paste this whole file into the SQL Editor as one
-- query; running it twice is a no-op the second time.

drop function if exists start_consultation(uuid);

create or replace function start_consultation(p_visit_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_visit visits;
begin
  if current_profile_role() <> 'doctor' then
    raise exception 'FORBIDDEN: only a doctor may start a consultation.';
  end if;

  select * into v_visit from visits where id = p_visit_id for update;
  if v_visit is null then raise exception 'NOT_FOUND: visit not found.'; end if;
  if v_visit.doctor_id <> auth.uid() then raise exception 'FORBIDDEN: not your visit.'; end if;

  -- Re-entry on a visit this same doctor already started: harmless no-op.
  if v_visit.status = 'in_consultation' then
    return;
  end if;

  if v_visit.status <> 'waiting' then
    raise exception 'INVALID_TRANSITION: cannot move visit from % to in_consultation.', v_visit.status;
  end if;

  update visits set status = 'in_consultation' where id = p_visit_id;
  perform write_audit_log(auth.uid(), 'visit_started', 'visit', p_visit_id::text, null);
end;
$$;

revoke execute on function start_consultation(uuid) from public, anon;
grant execute on function start_consultation(uuid) to authenticated;

-- Verification SELECT -- expect one row for the function with the argument
-- list: "p_visit_id uuid".
select proname, pg_get_function_arguments(oid) as args
from pg_proc
where proname = 'start_consultation';
