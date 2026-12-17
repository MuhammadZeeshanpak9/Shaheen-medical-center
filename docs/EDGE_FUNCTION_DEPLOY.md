# Deploying the `send-whatsapp-reminders` Edge Function

**This whole document is OPTIONAL while WhatsApp reminders stay off**
(`app_settings.whatsapp_reminders_enabled = false`, the default since
migration 0016). Nothing else in the schema depends on this function
existing — see `0015_whatsapp_reminders_cron.sql`'s own header comment for
the full reasoning. Skip this entirely until the clinic is actually ready to
send WhatsApp reminders through Twilio.

This document does not execute anything itself — every command below is for
you to run by hand, not something Claude Code runs on your behalf.

The function needs these secrets either way, regardless of which deployment
method you use:

| Secret name | Value |
|---|---|
| `TWILIO_ACCOUNT_SID` | Your Twilio account SID |
| `TWILIO_AUTH_TOKEN` | Your Twilio auth token |
| `TWILIO_WHATSAPP_FROM` | Your Twilio WhatsApp sender, e.g. `whatsapp:+14155238886` |
| `TWILIO_CONTENT_SID_1H` | The approved Twilio Content template SID for the 1-hour reminder |
| `TWILIO_CONTENT_SID_24H` | The approved Twilio Content template SID for the 24-hour reminder |
| `CRON_SECRET` | A long random value you generate yourself, e.g. `openssl rand -hex 32` — this is the ONLY thing the cron job needs to authenticate; it is never a service-role key (see the design rationale in `0015`'s header comment) |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` do **not** go in this list —
Supabase auto-injects both into every Edge Function's environment; never set
them manually.

## Method (a): Supabase CLI

```
supabase functions deploy send-whatsapp-reminders --no-verify-jwt
```

`--no-verify-jwt` is required — the function is called by `pg_net` with no
caller JWT at all, and authenticates the call itself via a constant-time
comparison of the `x-cron-secret` header against its own `CRON_SECRET`
secret.

Then set all six secrets in one command:

```
supabase secrets set \
  TWILIO_ACCOUNT_SID=... \
  TWILIO_AUTH_TOKEN=... \
  TWILIO_WHATSAPP_FROM=... \
  TWILIO_CONTENT_SID_1H=... \
  TWILIO_CONTENT_SID_24H=... \
  CRON_SECRET=...
```

## Method (b): Supabase Dashboard (no CLI)

1. In the dashboard, go to **Edge Functions** → **Deploy a new function**.
2. Name it exactly `send-whatsapp-reminders`.
3. Paste the full contents of `supabase/functions/send-whatsapp-reminders/index.ts`
   into the dashboard's code editor.
4. In the function's own settings, find the **"Enforce JWT verification"**
   toggle and turn it **OFF** — this is the dashboard equivalent of
   `--no-verify-jwt`. Without this, Supabase rejects the cron job's request
   before the function's own `CRON_SECRET` check ever runs, since there's no
   caller JWT to verify.
5. Go to **Edge Functions** → **Secrets** (or the function's own **Secrets**
   tab, depending on dashboard version) and add all six secrets from the
   table above, one at a time, with their real values.

## After either method: Vault + cron activation

Both deployment methods still need the matching Vault secrets and cron
activation from `docs/APPLY_MIGRATIONS.md` section 2d/2e — deploying the
function alone does not schedule anything. Follow those steps next.

## Verifying the deployment

After deploying and setting secrets, confirm the function is reachable and
checking its secret correctly:

```
curl -X POST 'https://<PROJECT_REF>.supabase.co/functions/v1/send-whatsapp-reminders' \
  -H "x-cron-secret: wrong-value"
```

Expect HTTP `401` — this confirms the function is deployed, `verify_jwt` is
off (otherwise you'd get a JWT-related error before your own code runs at
all), and the `CRON_SECRET` check is active. Retry with the real
`CRON_SECRET` value to confirm it returns `200` instead (it will report
`{"skipped": "reminders disabled in settings"}` if
`whatsapp_reminders_enabled` is still false, which is the expected result
until the clinic turns the feature on).
