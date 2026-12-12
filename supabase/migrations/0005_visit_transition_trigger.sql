-- Visit transition enforcement at the DB level — mirrors src/lib/visit-status.ts.
-- doctor_id is changeable only via reassign_visit (checked via a transaction-local flag).
-- patient_id and created_by are immutable after insert. dispensed/cancelled visits
-- are immutable for every role, including admin.

create or replace function enforce_visit_transition()
returns trigger
language plpgsql
as $$
begin
  if old.status in ('dispensed', 'cancelled') then
    raise exception 'Visit % is in a terminal state and cannot be modified.', old.id;
  end if;

  if new.patient_id is distinct from old.patient_id then
    raise exception 'patient_id is immutable after insert.';
  end if;
  if new.created_by is distinct from old.created_by then
    raise exception 'created_by is immutable after insert.';
  end if;

  if new.doctor_id is distinct from old.doctor_id then
    if coalesce(current_setting('app.allow_doctor_reassign', true), 'false') <> 'true' then
      raise exception 'doctor_id can only be changed via reassign_visit.';
    end if;
  end if;

  if new.status is distinct from old.status then
    if not (
      (old.status = 'waiting' and new.status in ('in_consultation', 'cancelled')) or
      (old.status = 'in_consultation' and new.status in ('prescribed', 'cancelled')) or
      (old.status = 'prescribed' and new.status in ('in_consultation', 'dispensed', 'cancelled'))
    ) then
      raise exception 'Illegal status transition: % -> %', old.status, new.status;
    end if;
  end if;

  return new;
end;
$$;

create trigger trg_enforce_visit_transition
  before update on visits
  for each row
  execute function enforce_visit_transition();

revoke execute on function enforce_visit_transition() from public, anon, authenticated;
