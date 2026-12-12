-- Helper functions — split into policy helpers (callable by `authenticated`,
-- since Postgres checks EXECUTE on functions called inside RLS policies
-- against the querying role — Addendum 9, correction A) and internal write
-- helpers (never callable by any client role).

-- ---------------------------------------------------------------------------
-- Policy helpers — STABLE, SECURITY DEFINER, explicit search_path, read-only,
-- return only what the caller is entitled to.
-- ---------------------------------------------------------------------------

create or replace function current_profile_role()
returns staff_role
language sql
stable
security definer
set search_path = public
as $$
  select role from profiles where id = auth.uid() and is_active = true;
$$;

create or replace function is_own_visit(p_visit_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from visits
    where id = p_visit_id and doctor_id = auth.uid()
  );
$$;

-- Doctor "read history of this visit's patient" helper: returns previous
-- visits for a patient, scoped so a doctor only gets this for patients they
-- actually have a visit with — never a blanket "all patients" read.
create or replace function doctor_patient_visit_history(p_patient_id uuid)
returns setof visits
language sql
stable
security definer
set search_path = public
as $$
  select v.* from visits v
  where v.patient_id = p_patient_id
    and exists (
      select 1 from visits v2
      where v2.patient_id = p_patient_id and v2.doctor_id = auth.uid()
    )
  order by v.created_at desc;
$$;

revoke execute on function current_profile_role() from public, anon;
grant execute on function current_profile_role() to authenticated;

revoke execute on function is_own_visit(uuid) from public, anon;
grant execute on function is_own_visit(uuid) to authenticated;

revoke execute on function doctor_patient_visit_history(uuid) from public, anon;
grant execute on function doctor_patient_visit_history(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Internal write helpers — never called directly by a client, only from
-- inside trigger/RPC bodies. REVOKE from PUBLIC, anon, AND authenticated.
-- ---------------------------------------------------------------------------

create or replace function normalize_pk_phone(raw text)
returns text
language plpgsql
immutable
as $$
declare
  digits text;
  has_plus boolean;
  national text;
begin
  if raw is null or raw = '' then return null; end if;
  has_plus := left(trim(raw), 1) = '+';
  digits := regexp_replace(raw, '[^0-9]', '', 'g');
  if digits = '' then return null; end if;

  if has_plus and left(digits, 2) = '92' then
    national := substring(digits from 3);
  elsif left(digits, 4) = '0092' then
    national := substring(digits from 5);
  elsif left(digits, 2) = '92' and length(digits) in (11, 12) then
    national := substring(digits from 3);
  elsif left(digits, 1) = '0' then
    national := substring(digits from 2);
  else
    national := digits;
  end if;

  if national !~ '^[0-9]{9,10}$' then return null; end if;

  if left(national, 1) = '3' and length(national) = 10 then
    return '92' || national;
  elsif left(national, 1) <> '3' and length(national) in (9, 10) then
    return '92' || national;
  else
    return null;
  end if;
end;
$$;

create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function write_audit_log(p_actor uuid, p_action text, p_entity_type text, p_entity_id text, p_details jsonb default null)
returns void
language sql
security definer
set search_path = public
as $$
  insert into audit_log (actor_id, action, entity_type, entity_id, details)
  values (p_actor, p_action, p_entity_type, p_entity_id, p_details);
$$;

revoke execute on function normalize_pk_phone(text) from public, anon, authenticated;
revoke execute on function set_updated_at() from public, anon, authenticated;
revoke execute on function write_audit_log(uuid, text, text, text, jsonb) from public, anon, authenticated;

create trigger trg_patients_updated_at before update on patients for each row execute function set_updated_at();
create trigger trg_visits_updated_at before update on visits for each row execute function set_updated_at();
create trigger trg_visit_charges_updated_at before update on visit_charges for each row execute function set_updated_at();
create trigger trg_medicines_updated_at before update on medicines for each row execute function set_updated_at();
