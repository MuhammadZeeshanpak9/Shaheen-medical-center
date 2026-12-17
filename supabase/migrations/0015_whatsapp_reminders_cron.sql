-- Schedules the send-whatsapp-reminders Edge Function to run every 5 minutes
-- via pg_cron + pg_net. Both extensions are available on all Supabase plans
-- (pg_cron runs in the "postgres" database by default).
--
-- Addendum 16, item 2: SAFE TO RE-RUN. Every statement in this file's SQL
-- body is `create extension if not exists`, inside a guard that only runs it
-- when the extension is actually available — pasting this file twice is a
-- no-op the second time.
--
-- Addendum 16, item 3: can this whole file be skipped while WhatsApp
-- reminders stay off (app_settings.whatsapp_reminders_enabled = false,
-- the default since migration 0016)? YES — confirmed by reading every later
-- migration (0016-0022): dispense_visit (0016/0018) and create_walkin_bill
-- (0019/0020) both insert into whatsapp_reminders ONLY inside an
-- `if (select whatsapp_reminders_enabled from app_settings where id = 1)
-- then ... end if;` guard — with the setting off, that insert never runs.
-- claim_whatsapp_reminders / expire_stale_whatsapp_reminders /
-- fail_stuck_whatsapp_reminders (0016) are service_role-only RPCs that
-- nothing else in this schema calls — they only ever run if something
-- invokes them, and the only thing that does is the Edge Function, which
-- this file's cron job is the only thing that triggers on a schedule. No
-- later migration's CREATE OR REPLACE, view, or FK references pg_cron,
-- pg_net, vault, or anything this file creates. Skipping 0015 entirely
-- leaves every other migration and RPC fully functional; WhatsApp reminders
-- simply never get scheduled or sent, which is the intended behavior while
-- the feature is off.
--
-- Everything below this point is either (a) fully automatic extension setup
-- that's safe to paste and a no-op if the extensions aren't available
-- (local PGlite), or (b) a clearly marked DASHBOARD-ONLY block further down
-- that is NOT valid to paste as SQL at all — it is commented out for a
-- reason, see that block's own delimiters.
--
-- SECURITY (Addendum 13, item 4d — supersedes Addendum 10, point 3's
-- service-role-key design): the cron job never carries the service-role key
-- at all, not even via Vault. It sends a random CRON_SECRET (also Vault-
-- stored) in a plain `x-cron-secret` header; the Edge Function is deployed
-- with verify_jwt = false and checks that header itself, in constant time,
-- against its own CRON_SECRET environment secret. Why this is safer than a
-- service-role key in Vault: (1) a service-role key is a JWT that grants full
-- database access if it ever leaks from cron.job, pg_net logs, or a
-- misconfigured header, whereas a leaked CRON_SECRET authorizes nothing
-- beyond "run this function" — the function re-validates everything else
-- itself on every call; (2) newer Supabase `sb_secret_...` API keys are not
-- JWTs either, so there is no equivalent "one key reads everything" risk to
-- begin with. The commented-out activation block below contains no real
-- values, only secret NAMES — safe to read, review, and commit.
--
-- ======== DASHBOARD-ONLY / OPTIONAL WHILE WHATSAPP IS OFF — SKIP OR RETRY THIS SECTION INDEPENDENTLY ======== --
-- Everything from here down to the matching "======== END DASHBOARD-ONLY" --
-- marker is either (a) a manual step with no SQL equivalent (deploying the
-- Edge Function, setting dashboard secrets) or (b) SQL that is commented OUT
-- on purpose and must be run separately, by hand, after the manual steps are
-- done — never by uncommenting it inside this same paste. None of it is
-- required for the rest of the schema to work (see the item 3 note above).
-- If any single step in here fails or needs redoing, redo only that step;
-- it does not affect anything else in this file or in later migrations.
-- ---------------------------------------------------------------------------
-- ONE-TIME SETUP — do this by hand in the Supabase SQL editor, NOT here:
-- ---------------------------------------------------------------------------
-- 1. Deploy the Edge Function with verify_jwt disabled (no caller JWT is
--    presented or required — the x-cron-secret header is the only auth):
--      supabase functions deploy send-whatsapp-reminders --no-verify-jwt
--    and set its secrets (Twilio credentials + content SIDs + the cron secret
--    itself — generate a long random value, e.g. `openssl rand -hex 32`):
--      supabase secrets set TWILIO_ACCOUNT_SID=... TWILIO_AUTH_TOKEN=... \
--        TWILIO_WHATSAPP_FROM=... TWILIO_CONTENT_SID_1H=... TWILIO_CONTENT_SID_24H=... \
--        CRON_SECRET=...
--
-- 2. Store the function URL and that SAME cron secret value as Vault secrets
--    (run each once, with your real values — these calls themselves are never
--    logged to cron.job, only the secret NAME is referenced from there):
--
--      select vault.create_secret(
--        'https://<PROJECT_REF>.supabase.co/functions/v1/send-whatsapp-reminders',
--        'whatsapp_reminders_function_url'
--      );
--      select vault.create_secret(
--        '<CRON_SECRET_VALUE>',
--        'whatsapp_reminders_cron_secret'
--      );
--
--    To check they were created:    select name from vault.decrypted_secrets;
--    To update a secret's value later, use vault.update_secret(id, new_secret).
--
-- 3. Immediately before enabling the cron job for the first time, run this
--    one-time cleanup so no pre-existing stale 'pending' row (one whose
--    scheduled_for is already more than 2 hours in the past, e.g. because
--    reminders sat disabled for a while) gets sent the moment the job starts
--    (Addendum 12, A2b):
--
--      select expire_stale_whatsapp_reminders();
--
-- 4. Only after the function is deployed AND both vault secrets exist AND
--    step 3 has been run, run the activation block below (uncommented) in
--    the SQL editor:
--
--   select cron.schedule(
--     'send-whatsapp-reminders',
--     '*/5 * * * *',
--     $cron$
--     select net.http_post(
--       url := (select decrypted_secret from vault.decrypted_secrets where name = 'whatsapp_reminders_function_url'),
--       headers := jsonb_build_object(
--         'Content-Type', 'application/json',
--         'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'whatsapp_reminders_cron_secret')
--       ),
--       body := '{}'::jsonb,
--       timeout_milliseconds := 20000
--     );
--     $cron$
--   );
--
-- To check it's running:     select * from cron.job;
-- To see recent run results: select * from cron.job_run_details order by start_time desc limit 20;
-- To stop it:                select cron.unschedule('send-whatsapp-reminders');
-- ---------------------------------------------------------------------------
-- ======== END DASHBOARD-ONLY / OPTIONAL WHILE WHATSAPP IS OFF ======== --
-- Everything from here to the end of the file IS real, executable SQL that
-- runs as part of this same paste — it just happens to be a no-op on any
-- plan/project where these three extensions aren't installable (including
-- local PGlite), per the guard pattern below.

-- pg_cron/pg_net/supabase_vault are available on every real Supabase project
-- but not on local PGlite (used by scripts/verify-step7 for pre-deploy
-- validation). Addendum 12, A4: a blanket "exception when others" around
-- CREATE EXTENSION would also swallow a REAL failure on Supabase itself (e.g.
-- the extension exists in pg_available_extensions but creation fails for some
-- other reason — a permissions problem, a version mismatch) and silently
-- continue as if nothing were wrong. Instead, check pg_available_extensions
-- first: skip only when the extension is genuinely not installable in this
-- environment (PGlite), and let any other failure propagate and fail the
-- migration loudly, the way every other migration failure does.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
  else
    raise notice 'pg_cron not present in pg_available_extensions — skipping (expected on local PGlite, not on real Supabase).';
  end if;
end;
$$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
  else
    raise notice 'pg_net not present in pg_available_extensions — skipping (expected on local PGlite, not on real Supabase).';
  end if;
end;
$$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'supabase_vault') then
    create extension if not exists supabase_vault;
  else
    raise notice 'supabase_vault not present in pg_available_extensions — skipping (expected on local PGlite, not on real Supabase).';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Addendum 16, item 2: verification. On a real Supabase project, expect THREE
-- rows (pg_cron, pg_net, supabase_vault all installed). On a project where
-- this file was correctly SKIPPED per item 3, or on local PGlite, expect
-- ZERO rows — that is also a correct, expected result, not a failure.
-- ---------------------------------------------------------------------------
select extname from pg_extension where extname in ('pg_cron', 'pg_net', 'supabase_vault') order by extname;
