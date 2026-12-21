-- Addendum 23, Phase 2, Stage 6: a readable audit log. Admin currently sees
-- raw action codes and truncated uuids (src/app/portal/admin/audit/page.tsx)
-- — this migration adds one admin-only RPC that resolves every entity
-- reference server-side so the client never has to guess which table a
-- given entity_type/entity_id pair belongs to.
--
-- SAFE TO RE-RUN: DROP FUNCTION (exact signature) then CREATE, same
-- convention as every prior migration. 0001-0033 and 0035 are already
-- applied to the live project and are FROZEN; this file only adds a new
-- function, it alters no table and replaces no existing function.
--
-- Human-readable ACTION labels (e.g. "Visit cancelled" for 'visit_cancelled')
-- are intentionally NOT computed here — they are a pure string->string lookup
-- with no need for a database round-trip, so src/lib/audit-labels.ts (a
-- plain TypeScript map, covering every action string used anywhere in
-- 0001-0036 and both adapters) is the single source of truth for them, with
-- a readable fallback formatter for anything not yet listed. Building that
-- same map twice (once in SQL, once in TS) would only invite drift. This
-- RPC's job is narrower and genuinely needs the database: resolving entity
-- IDs into human descriptions via joins the client isn't allowed to run
-- itself (reception/pharmacy/doctor have no base-table SELECT on most of
-- these tables, and even for an admin caller, the client would otherwise
-- need N additional round-trips per audit page load).
--
-- entity_description resolution by entity_type (every entity_type literal
-- that any write_audit_log call anywhere in 0001-0033/0035/0036 actually
-- uses — confirmed by grepping every migration, not guessed):
--   'visit'    -> "Visit — <patient full_name> (<patient_code>)"
--   'patient'  -> "Patient — <full_name> (<patient_code>)"
--   'bill'     -> walk-in bill -> "Walk-in bill <walkin_bill_code>"
--                 (bills.entity rows written with entity_type='bill' are
--                 always walk-in bills — visit-linked bills are referenced
--                 via entity_type='visit' instead, confirmed by reading
--                 every write_audit_log call site)
--   'medicine' -> "Medicine — <name> (<code>)"
--   'test'     -> "Test — <name> (<code>)"
--   'walkin_service' -> "Service — <name>"
--   'settings' -> "Clinic settings" (singleton, no row to join)
--   'receivable_entries' -> no further join (would require resolving a
--                 patient OR a walk-in customer_phone depending on scope,
--                 and the existing receivable RPCs deliberately never let a
--                 pharmacy/reception caller hold a cross-scope patient_id —
--                 admin already sees the relevant patient/customer name on
--                 the Receivables page itself) -> "Payment/write-off entry"
--   anything else (should not occur; fails open to a readable fallback
--                 rather than raising) -> "<entity_type> <entity_id>"
--
-- Raw entity_id/actor_id are still returned (as entity_id/actor_id columns)
-- for the client's expandable "details" disclosure — they are simply never
-- the PRIMARY thing the function surfaces; entity_description is.

drop function if exists list_audit_log_readable(timestamptz, timestamptz, uuid, text, int);

-- Small helper: entity_id is a free-text column (0002) — some rows store a
-- real uuid (e.g. a visit/patient/bill id), others store a literal non-uuid
-- string (e.g. 'singleton' for settings_updated). A plain `::uuid` cast
-- raises on the latter regardless of surrounding AND/CASE guards — Postgres
-- does not reliably short-circuit a casting failure out of a WHERE/JOIN
-- clause — so this returns NULL for anything that doesn't look like a uuid
-- instead of ever attempting an unsafe cast.
drop function if exists safe_uuid(text);
create or replace function safe_uuid(p_value text)
returns uuid
language sql
immutable
as $$
  select case when p_value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then p_value::uuid else null end;
$$;
revoke execute on function safe_uuid(text) from public, anon, authenticated;

create or replace function list_audit_log_readable(
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_actor uuid default null,
  p_action text default null,
  p_limit int default 200
)
returns table (
  id uuid,
  created_at timestamptz,
  actor_id uuid,
  actor_name text,
  action text,
  entity_type text,
  entity_id text,
  entity_description text,
  details jsonb
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_profile_role() <> 'admin' then raise exception 'FORBIDDEN: only admin may read the audit log.'; end if;
  if p_limit is null or p_limit <= 0 or p_limit > 200 then
    raise exception 'VALIDATION_ERROR: limit must be between 1 and 200.';
  end if;

  return query
  select
    a.id,
    a.created_at,
    a.actor_id,
    coalesce(actor.full_name, 'Unknown') as actor_name,
    a.action,
    a.entity_type,
    a.entity_id,
    case a.entity_type
      when 'visit' then
        coalesce('Visit — ' || p_visit.full_name || ' (' || p_visit.patient_code || ')', 'Visit ' || a.entity_id)
      when 'patient' then
        coalesce('Patient — ' || p_patient.full_name || ' (' || p_patient.patient_code || ')', 'Patient ' || a.entity_id)
      when 'bill' then
        coalesce('Walk-in bill ' || b.walkin_bill_code, 'Bill ' || a.entity_id)
      when 'medicine' then
        coalesce('Medicine — ' || m.name || ' (' || m.code || ')', 'Medicine ' || a.entity_id)
      when 'test' then
        coalesce('Test — ' || t.name || ' (' || t.code || ')', 'Test ' || a.entity_id)
      when 'walkin_service' then
        coalesce('Service — ' || ws.name, 'Service ' || a.entity_id)
      when 'settings' then
        'Clinic settings'
      when 'receivable_entries' then
        'Payment/write-off entry'
      else
        a.entity_type || ' ' || a.entity_id
    end as entity_description,
    a.details
  from audit_log a
  left join profiles actor on actor.id = a.actor_id
  left join lateral (
    select v.patient_id
    from visits v
    where a.entity_type = 'visit' and v.id = safe_uuid(a.entity_id)
  ) v_lookup on true
  left join lateral (
    select pt.full_name, pt.patient_code
    from patients pt
    where v_lookup.patient_id is not null and pt.id = v_lookup.patient_id
  ) p_visit on true
  left join lateral (
    select pt2.full_name, pt2.patient_code
    from patients pt2
    where a.entity_type = 'patient' and pt2.id = safe_uuid(a.entity_id)
  ) p_patient on true
  left join bills b on a.entity_type = 'bill' and b.id = safe_uuid(a.entity_id)
  left join medicines m on a.entity_type = 'medicine' and m.id = safe_uuid(a.entity_id)
  left join tests t on a.entity_type = 'test' and t.id = safe_uuid(a.entity_id)
  left join walkin_services ws on a.entity_type = 'walkin_service' and ws.id = safe_uuid(a.entity_id)
  where (p_from is null or a.created_at >= p_from)
    and (p_to is null or a.created_at < p_to)
    and (p_actor is null or a.actor_id = p_actor)
    and (p_action is null or a.action = p_action)
  order by a.created_at desc
  limit p_limit;
end;
$$;

revoke execute on function list_audit_log_readable(timestamptz, timestamptz, uuid, text, int) from public, anon;
grant execute on function list_audit_log_readable(timestamptz, timestamptz, uuid, text, int) to authenticated;

-- ---------------------------------------------------------------------------
-- Verification (read-only)
-- ---------------------------------------------------------------------------
select
  p.proname,
  pg_get_function_identity_arguments(p.oid) as args
from pg_proc p
where p.proname = 'list_audit_log_readable';
