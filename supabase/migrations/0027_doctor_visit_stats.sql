-- Addendum 17, Part C: doctor_visit_stats — visit/unique-patient counts for
-- a doctor's dashboard (and, with p_doctor_id, the admin dashboard's
-- per-doctor table).
--
-- Design notes (read before modifying):
--   - A visit "counts" only once FINISHED: status in ('prescribed',
--     'dispensed'), bucketed by prescribed_at (not created_at) — a visit
--     created yesterday but only finished today counts for today, since
--     prescribed_at is the moment the clinical work actually happened.
--   - All period boundaries are computed in Asia/Karachi, not UTC, so a
--     visit finished at 11:30pm Karachi time counts for that Karachi day
--     even though it's already past midnight UTC.
--   - Weeks start MONDAY (ISO 8601 week, which date_trunc('week', ...)
--     already uses in Postgres — no manual day-of-week arithmetic needed).
--   - Months are calendar months (1st to end of month), not rolling 30-day
--     windows.
--   - Returns BOTH the current period's numbers and the previous equivalent
--     period's numbers (e.g. this week vs last week) in one row, so the UI
--     never needs two round trips to show a comparison.
--   - A doctor may only ever see their OWN numbers (p_doctor_id is silently
--     ignored/forced to auth.uid() for a doctor caller — not an error,
--     since the two legitimate callers (doctor dashboard card, which never
--     passes p_doctor_id; admin per-doctor table, which always does) never
--     collide). Admin may pass any doctor id, or null to mean "all doctors
--     combined" (useful for a clinic-wide total row).
--
-- Addendum 20, item 3 FIX — real timezone bug (not a PGlite quirk):
--   `now() at time zone 'Asia/Karachi'` returns a `timestamp` WITHOUT time
--   zone (a naive Karachi wall-clock value). The OLD code then did
--   `date_trunc('day', <that naive value>) at time zone 'Asia/Karachi'` —
--   applying `AT TIME ZONE` a SECOND time to an already-shifted naive value.
--   For a naive timestamp, `AT TIME ZONE <zone>` means "interpret this naive
--   value AS IF it were UTC, then convert to <zone>" — i.e. it does a
--   SUBTRACT-the-offset conversion, not an ADD. Applying it twice therefore
--   shifts the value by the zone offset in the WRONG net direction overall,
--   putting period boundaries off by ~10 hours (and, near a month boundary,
--   off by a whole day). This is a real bug on real Postgres/Supabase, not
--   a PGlite-only artifact.
--
--   FIX: do ALL calendar math (date_trunc day/week/month, +1 day/+7 days/
--   +1 month, previous-period) on plain `timestamp` (naive, representing
--   Karachi wall-clock) variables — never re-applying `AT TIME ZONE` to an
--   already-naive value. Only ONCE, at the very end, convert each final
--   naive boundary into a real `timestamptz` for comparison against
--   `visits.prescribed_at` (a timestamptz column), via
--   `<naive karachi timestamp> AT TIME ZONE 'Asia/Karachi'` — this specific
--   direction (naive-to-timestamptz) means "interpret this naive value AS
--   Karachi wall-clock time, convert to UTC-backed timestamptz," which is
--   the correct, non-double-shifting conversion.
--
--   Added `p_as_of timestamptz default null` (null = now()) so this can be
--   pinned to a fixed instant for deterministic testing. Added a small
--   helper `stats_period_bounds(p_period, p_as_of)` that computes and
--   returns the boundary timestamps directly, so the period-math logic is
--   testable independently of the visit-aggregation logic.
--
--   Addendum 20 re-check (this migration): an EARLIER report in this
--   project claimed the local PGlite harness cannot apply the named IANA
--   zone 'Asia/Karachi' correctly. Re-tested directly against this exact
--   function on the current PGlite version while writing this fix:
--   `stats_period_bounds('day', '2026-12-17 00:10:00+05'::timestamptz)`
--   returns `2026-12-16 19:00:00+00`, which IS `2026-12-17 00:00:00+05` —
--   the correct boundary. The named-zone conversion works correctly here,
--   in both directions (timestamptz->naive and naive->timestamptz), on this
--   PGlite version. That earlier claim does not reproduce; this project's
--   own SQL checks therefore test this function directly with the real
--   named zone, not a fixed-offset substitute. (A fixed numeric offset like
--   '+05' was separately found to have INVERTED sign semantics vs. what one
--   might expect for at least one direction — do not use a fixed offset as
--   a "safer" substitute for the named zone; it is not equivalent.) The
--   verification query below remains useful as a self-check to run for real
--   on Supabase regardless, since PGlite and real Postgres can still differ
--   in general and this is cheap to re-confirm after a real deploy.
--
-- SAFE TO RE-RUN: yes. Pure `create or replace function` + idempotent
-- grant/revoke statements. Paste this whole file into the SQL Editor as one
-- query; running it twice is a no-op the second time.

drop function if exists doctor_visit_stats(text, uuid);
drop function if exists stats_period_bounds(text, timestamptz);

-- ---------------------------------------------------------------------------
-- stats_period_bounds: pure boundary-math helper, no table access. Exposed
-- as its own function (not just inlined into doctor_visit_stats) so the
-- period math itself can be tested/self-checked independently.
-- ---------------------------------------------------------------------------
create or replace function stats_period_bounds(p_period text, p_as_of timestamptz default null)
returns table (
  period_start timestamptz,
  period_end timestamptz,
  previous_period_start timestamptz,
  previous_period_end timestamptz
)
language plpgsql
stable
set search_path = public
as $$
declare
  v_as_of timestamptz := coalesce(p_as_of, now());
  v_now_karachi timestamp; -- naive — Karachi wall-clock reading of v_as_of
  v_start timestamp;
  v_end timestamp;
  v_prev_start timestamp;
  v_prev_end timestamp;
begin
  if p_period not in ('day', 'week', 'month') then
    raise exception 'VALIDATION_ERROR: p_period must be one of day, week, month.';
  end if;

  -- timestamptz -> naive Karachi wall-clock: this direction of AT TIME ZONE
  -- means "convert this UTC-backed instant into <zone>'s local civil time,
  -- dropping the zone" — the correct first step.
  v_now_karachi := v_as_of at time zone 'Asia/Karachi';

  if p_period = 'day' then
    v_start := date_trunc('day', v_now_karachi);
    v_end := v_start + interval '1 day';
    v_prev_start := v_start - interval '1 day';
    v_prev_end := v_start;
  elsif p_period = 'week' then
    v_start := date_trunc('week', v_now_karachi); -- Postgres date_trunc('week', ...) is ISO 8601 Monday-start.
    v_end := v_start + interval '7 days';
    v_prev_start := v_start - interval '7 days';
    v_prev_end := v_start;
  else
    v_start := date_trunc('month', v_now_karachi);
    v_end := v_start + interval '1 month';
    v_prev_start := v_start - interval '1 month';
    v_prev_end := v_start;
  end if;

  -- naive Karachi wall-clock -> timestamptz: this direction means "interpret
  -- this naive value AS Karachi local time, convert to its UTC-backed
  -- instant" — the correct, single, final conversion. Never re-applied.
  return query select
    v_start at time zone 'Asia/Karachi',
    v_end at time zone 'Asia/Karachi',
    v_prev_start at time zone 'Asia/Karachi',
    v_prev_end at time zone 'Asia/Karachi';
end;
$$;

revoke execute on function stats_period_bounds(text, timestamptz) from public, anon;
grant execute on function stats_period_bounds(text, timestamptz) to authenticated;

create or replace function doctor_visit_stats(p_period text, p_doctor_id uuid default null, p_as_of timestamptz default null)
returns table (
  doctor_id uuid,
  period_visits bigint,
  period_unique_patients bigint,
  previous_period_visits bigint,
  previous_period_unique_patients bigint
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role staff_role;
  v_doctor_id uuid;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_prev_start timestamptz;
  v_prev_end timestamptz;
begin
  v_role := current_profile_role();
  if v_role not in ('doctor', 'admin') then
    raise exception 'FORBIDDEN: only a doctor or admin may read visit statistics.';
  end if;

  if v_role = 'doctor' then
    v_doctor_id := auth.uid();
  else
    v_doctor_id := p_doctor_id;
  end if;

  select b.period_start, b.period_end, b.previous_period_start, b.previous_period_end
  into v_period_start, v_period_end, v_prev_start, v_prev_end
  from stats_period_bounds(p_period, p_as_of) b;

  return query
  select
    v_doctor_id,
    count(*) filter (where v.prescribed_at >= v_period_start and v.prescribed_at < v_period_end) as period_visits,
    count(distinct v.patient_id) filter (where v.prescribed_at >= v_period_start and v.prescribed_at < v_period_end) as period_unique_patients,
    count(*) filter (where v.prescribed_at >= v_prev_start and v.prescribed_at < v_prev_end) as previous_period_visits,
    count(distinct v.patient_id) filter (where v.prescribed_at >= v_prev_start and v.prescribed_at < v_prev_end) as previous_period_unique_patients
  from visits v
  where v.status in ('prescribed', 'dispensed')
    and v.prescribed_at >= v_prev_start
    and v.prescribed_at < v_period_end
    and (v_doctor_id is null or v.doctor_id = v_doctor_id);
end;
$$;

revoke execute on function doctor_visit_stats(text, uuid, timestamptz) from public, anon;
grant execute on function doctor_visit_stats(text, uuid, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- Verification — re-run this self-check on REAL Supabase after applying (see
-- the design note above: this exact self-check, with the real named zone,
-- already passes on the local PGlite harness and in
-- scripts/verify-step7/run-checks.mjs — re-confirming on real Postgres is
-- cheap and still worth doing since PGlite and real Postgres can differ).
--
-- select * from stats_period_bounds('day', '2026-12-17 00:10:00+05'::timestamptz);
-- expect: period_start = 2026-12-17 00:00:00+05, period_end = 2026-12-18 00:00:00+05
--
-- select * from stats_period_bounds('week', '2026-12-17 00:10:00+05'::timestamptz);
-- expect: period_start = 2026-12-14 00:00:00+05 (Monday), period_end = 2026-12-21 00:00:00+05
--
-- select * from stats_period_bounds('month', '2026-12-17 00:10:00+05'::timestamptz);
-- expect: period_start = 2026-12-01 00:00:00+05, period_end = 2027-01-01 00:00:00+05
-- ---------------------------------------------------------------------------
select proname, pg_get_function_arguments(oid) as args
from pg_proc
where proname in ('doctor_visit_stats', 'stats_period_bounds')
order by proname;
-- expect 2 rows:
--   doctor_visit_stats: "p_period text, p_doctor_id uuid DEFAULT NULL::uuid, p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone"
--   stats_period_bounds: "p_period text, p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone"
