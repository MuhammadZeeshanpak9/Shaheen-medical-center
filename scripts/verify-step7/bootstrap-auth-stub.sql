-- Minimal stand-in for Supabase's auth schema, used only by the local PGlite
-- validation harness (Step 7 pre-check) — never applied to a real Supabase
-- project, which already has the real auth schema. This lets our migrations'
-- `references auth.users(id)` and `auth.uid()` calls resolve.

create schema if not exists auth;

create table if not exists auth.users (
  id uuid primary key default gen_random_uuid()
);

-- auth.uid() normally reads a JWT claim set by PostgREST per-request. Here we
-- fake it via a session-local setting the test harness sets with SET ROLE's
-- accompanying `SET LOCAL app.current_uid`.
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('app.current_uid', true), '')::uuid;
$$;

-- Supabase's `authenticated` and `anon` roles.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end $$;
