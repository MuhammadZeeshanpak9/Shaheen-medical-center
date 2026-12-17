-- Addendum 18, item 4: the doctor/reception/admin Realtime channel on
-- `visits` must be private too, now that the project's "Allow public access
-- to channels" setting is OFF.
--
-- BUG (confirmed by the user's own review, correcting an earlier assumption
-- of mine): with public access off, Supabase rejects any channel join that
-- is not `{ config: { private: true } }` (error PrivateOnly) and checks
-- every such join against RLS policies on realtime.messages -- this applies
-- to postgres_changes channels exactly like it applies to Broadcast. Only the
-- pharmacy-queue Broadcast channel (migration 0017) was ever made private and
-- given a realtime.messages policy; the doctor/reception/admin
-- `visits-changes-<userId>` postgres_changes channel (src/lib/data/supabase/
-- realtime.ts) was left public-channel-shaped, so with public access off it
-- would now fail to even join.
--
-- FIX: src/lib/data/supabase/realtime.ts now constructs that channel with
-- `{ config: { private: true } }`. This migration adds the matching SELECT
-- policy on realtime.messages, following the exact same pattern 0017 used
-- for 'pharmacy-queue' -- a topic-scoped policy on realtime.messages, guarded
-- against local PGlite (which has no `realtime` schema at all). Pharmacy is
-- deliberately NOT included in this policy's role list -- it keeps using
-- only its own 'pharmacy-queue' policy from 0017.
--
-- SAFE TO RE-RUN: the policy is dropped first (if it exists) then recreated,
-- same idempotency convention this migration series uses for every other
-- `create policy` statement (see 0017, 0011, etc.) -- a second paste
-- reproduces the same end state.
--
-- This migration touches ONLY realtime.messages. It does not alter, and is
-- not required by, any RLS policy on the `visits` table itself -- base-table
-- SELECT via visits' own RLS (is_own_visit() for doctor;
-- visits_select_reception_admin for reception/admin) is unchanged and still
-- independently gates which *rows* postgres_changes can ever deliver; this
-- new policy only gates whether a session may *join the channel* at all.

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'realtime') and exists (
    select 1 from information_schema.tables where table_schema = 'realtime' and table_name = 'messages'
  ) then
    execute 'drop policy if exists "visits_staff_can_receive_visits_channel" on realtime.messages';
    execute $pol$
      create policy "visits_staff_can_receive_visits_channel" on realtime.messages
        for select
        to authenticated
        using (
          realtime.topic() = 'visits-changes-' || auth.uid()::text
          and current_profile_role() in ('admin', 'receptionist', 'doctor')
        );
    $pol$;
  else
    raise notice 'realtime.messages not available -- skipping RLS policy (expected on local PGlite, not on real Supabase).';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Verification: on the real project (where realtime.messages exists), this
-- lists both topic-scoped policies on realtime.messages side by side --
-- expect exactly 2 rows: "pharmacy_admin_can_receive_pharmacy_queue" (from
-- migration 0017) and "visits_staff_can_receive_visits_channel" (this
-- migration). On local PGlite, realtime.messages does not exist, so this
-- SELECT returns 0 rows -- that is expected there, not a failure.
-- ---------------------------------------------------------------------------
select polname, pg_get_expr(polqual, polrelid) as using_expression
from pg_policy
where polrelid = (
  select c.oid
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'realtime' and c.relname = 'messages'
)
order by polname;
