// Polls whatsapp_reminders for due, pending rows and sends each via Twilio's
// WhatsApp Business API, using the Meta-approved message templates configured
// in Twilio's Content API (contentSid) — plain free-text is not deliverable
// outside a 24h customer-initiated window, which this always is (the clinic
// is initiating 1h/24h after the visit).
//
// TEMPLATE VARIABLES (Addendum 13, item 4a) — each approved Content template
// must be written to expect exactly ONE variable:
//   {{1}} = the patient's first name only (first whitespace-separated token
//           of patients.full_name, trimmed; "Patient" if that's empty/blank).
// There is no {{2}} — the clinic name is NOT passed as a variable. Both
// templates (TWILIO_CONTENT_SID_1H and TWILIO_CONTENT_SID_24H) must have the
// clinic name baked into their approved template text as fixed wording, not
// as a variable, since it never changes per-send.
//
// Invoked on a schedule by pg_cron (see supabase/migrations/0015's commented-
// out activation block). Requires these Supabase Edge Function secrets:
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_WHATSAPP_FROM (e.g. "whatsapp:+14155238886")
//   TWILIO_CONTENT_SID_1H, TWILIO_CONTENT_SID_24H (approved template SIDs)
//   CRON_SECRET (Addendum 13, item 4d — see below)
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (auto-injected by Supabase for Edge Functions;
//     used only for this function's OWN Supabase client — never sent to or
//     required of the cron caller, see item 4d)
//
// AUTH (Addendum 13, item 4d): this function is deployed with verify_jwt =
// false (see the `supabase functions deploy` note in supabase/migrations/0015)
// and instead requires a random CRON_SECRET in an `x-cron-secret` request
// header, compared in constant time. The service-role key is never required
// from the CALLER (pg_cron/pg_net) at all — it is read once from this
// function's own environment (auto-injected by Supabase) to build the
// Supabase client used internally. This is safer than putting the
// service-role key in Vault for the cron job to forward as a bearer token:
// (1) new Supabase `sb_secret_...` API keys are not JWTs and a service-role
// JWT grants full database access if it ever leaks from cron.job, pg_net
// logs, or a misconfigured header; (2) a leaked CRON_SECRET can only ever
// trigger an extra run of THIS function (which re-validates everything
// itself — enabled flag, staleness, claim, phone format — on every run), it
// cannot read or write anything else in the database directly.
//
// Addendum 12, section A2 hardening, all enforced here:
//   a) re-checks whatsapp_reminders_enabled at SEND time, not just at schedule time.
//   b) expires (cancels) anything more than 2h past its scheduled_for instead of sending late.
//   c) claims rows atomically via the claim_whatsapp_reminders RPC (FOR UPDATE SKIP LOCKED)
//      before calling Twilio, so two overlapping runs can never double-send; a row stuck in
//      'sending' for >15min is force-failed by fail_stuck_whatsapp_reminders, never auto-retried.
//   d) a non-canonical-mobile phone number is failed without ever calling Twilio.
//   e) processes at most 25 reminders per run.
// No phone numbers or patient names are ever written to error_message or to console logs —
// only reminder ids, visit ids, and kinds, which identify a row without identifying a person.

import { createClient } from "jsr:@supabase/supabase-js@2";

const MAX_REMINDERS_PER_RUN = 25;

// Canonical mobile format from src/lib/phone.ts: digit-only "923xxxxxxxxx" (12 digits, starts with 923).
const CANONICAL_MOBILE_RE = /^923\d{9}$/;

interface ClaimedRow {
  id: string;
  visit_id: string;
  patient_id: string;
  kind: "1h" | "24h";
  scheduled_for: string;
}

interface PatientRow {
  id: string;
  full_name: string;
  phone: string; // canonical digit-only, e.g. "923001234567"
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function firstNameOf(fullName: string): string {
  const trimmed = fullName.trim();
  if (!trimmed) return "Patient";
  return trimmed.split(/\s+/)[0] || "Patient";
}

Deno.serve(async (req) => {
  // Addendum 13, item 4d: no JWT/service-role key is required of the caller.
  // A random shared secret in a plain header is all the cron job needs to
  // send, and it authorizes nothing beyond "run this function."
  const cronSecret = Deno.env.get("CRON_SECRET") ?? "";
  const providedSecret = req.headers.get("x-cron-secret") ?? "";
  if (!cronSecret || !providedSecret || !constantTimeEquals(providedSecret, cronSecret)) {
    // Log nothing about the provided value — only that an attempt was rejected.
    console.log("rejected: missing or invalid x-cron-secret");
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const twilioAccountSid = Deno.env.get("TWILIO_ACCOUNT_SID")!;
  const twilioAuthToken = Deno.env.get("TWILIO_AUTH_TOKEN")!;
  const twilioFrom = Deno.env.get("TWILIO_WHATSAPP_FROM")!;
  const contentSid1h = Deno.env.get("TWILIO_CONTENT_SID_1H");
  const contentSid24h = Deno.env.get("TWILIO_CONTENT_SID_24H");

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  // A2a: re-check the master switch at send time — it may have been turned
  // off after these rows were scheduled.
  const { data: settingsRow } = await supabase.from("app_settings").select("whatsapp_reminders_enabled").eq("id", 1).maybeSingle();
  if (!settingsRow?.whatsapp_reminders_enabled) {
    return new Response(JSON.stringify({ skipped: "reminders disabled in settings" }), { status: 200 });
  }

  // A2b: cancel anything too stale to send before claiming anything new.
  await supabase.rpc("expire_stale_whatsapp_reminders");
  // A2c: force-fail anything stuck in 'sending' from a previous run that
  // died mid-flight, before this run claims new rows.
  await supabase.rpc("fail_stuck_whatsapp_reminders");

  // A2c + A2e: atomically claim up to 25 due rows, flipping them to
  // 'sending' in the same statement so no other concurrent run can claim them.
  const { data: claimed, error: claimError } = await supabase.rpc("claim_whatsapp_reminders", { p_limit: MAX_REMINDERS_PER_RUN });

  if (claimError) {
    console.error("claim_whatsapp_reminders failed", claimError.message);
    return new Response(JSON.stringify({ error: "claim failed" }), { status: 500 });
  }
  if (!claimed || claimed.length === 0) {
    return new Response(JSON.stringify({ sent: 0 }), { status: 200 });
  }

  const results: Array<{ id: string; ok: boolean }> = [];

  for (const reminder of claimed as ClaimedRow[]) {
    const { data: patient } = await supabase.from("patients").select("id, full_name, phone").eq("id", reminder.patient_id).maybeSingle();
    if (!patient) {
      const { error: updateError } = await supabase.from("whatsapp_reminders").update({ status: "failed", error_message: "Patient not found." }).eq("id", reminder.id);
      if (updateError) console.error(`reminder ${reminder.id}: failed to record 'failed' status (patient not found) — ${updateError.message}`);
      results.push({ id: reminder.id, ok: false });
      console.log(`reminder ${reminder.id} (visit ${reminder.visit_id}, ${reminder.kind}): failed — patient not found`);
      continue;
    }

    // A2d: reject anything that isn't a canonical mobile number (e.g. a
    // landline) without ever calling Twilio — WhatsApp delivery to a landline
    // is not possible, so attempting it would just waste a Twilio call.
    const phone = (patient as PatientRow).phone;
    if (!CANONICAL_MOBILE_RE.test(phone)) {
      const { error: updateError } = await supabase
        .from("whatsapp_reminders")
        .update({ status: "failed", error_message: "Not a mobile number, cannot send WhatsApp." })
        .eq("id", reminder.id);
      if (updateError) console.error(`reminder ${reminder.id}: failed to record 'failed' status (not mobile) — ${updateError.message}`);
      results.push({ id: reminder.id, ok: false });
      console.log(`reminder ${reminder.id} (visit ${reminder.visit_id}, ${reminder.kind}): failed — not a mobile number`);
      continue;
    }

    const contentSid = reminder.kind === "1h" ? contentSid1h : contentSid24h;
    if (!contentSid) {
      const { error: updateError } = await supabase
        .from("whatsapp_reminders")
        .update({ status: "failed", error_message: `No Twilio content SID configured for kind=${reminder.kind}.` })
        .eq("id", reminder.id);
      if (updateError) console.error(`reminder ${reminder.id}: failed to record 'failed' status (missing content SID) — ${updateError.message}`);
      results.push({ id: reminder.id, ok: false });
      console.log(`reminder ${reminder.id} (visit ${reminder.visit_id}, ${reminder.kind}): failed — missing content SID`);
      continue;
    }

    try {
      const messageSid = await sendTwilioWhatsapp({
        accountSid: twilioAccountSid,
        authToken: twilioAuthToken,
        from: twilioFrom,
        toPhoneDigits: phone,
        contentSid,
        // Addendum 13, item 4a: ONLY {"1": firstName} — no clinic name variable.
        contentVariables: { "1": firstNameOf((patient as PatientRow).full_name) },
      });

      // Addendum 13, item 4b/4c: Twilio already accepted the message at this
      // point (sendTwilioWhatsapp did not throw) — if recording that outcome
      // fails, we must NOT retry the send (that would risk a duplicate
      // message to the patient). Log the reminder id only and move on; the
      // row is left in 'sending' and will be swept up by
      // fail_stuck_whatsapp_reminders after 15 minutes, landing on 'failed'
      // with "stuck, not auto-retried" — an accurate description, since this
      // function will never re-send it.
      const { error: updateError } = await supabase
        .from("whatsapp_reminders")
        .update({ status: "sent", sent_at: new Date().toISOString(), twilio_message_sid: messageSid })
        .eq("id", reminder.id);
      if (updateError) {
        console.error(`reminder ${reminder.id}: Twilio accepted the message but recording 'sent' failed — will NOT retry sending.`);
      }
      results.push({ id: reminder.id, ok: true });
      console.log(`reminder ${reminder.id} (visit ${reminder.visit_id}, ${reminder.kind}): sent`);
    } catch (err) {
      // Never put the error text from Twilio into error_message/logs verbatim —
      // a 4xx Twilio error body can echo back the To/From phone number we sent.
      // Keep only a short, PII-free classification.
      const status = err instanceof TwilioError ? err.status : undefined;
      const message = status ? `Twilio request failed (HTTP ${status}).` : "Twilio request failed.";
      const { error: updateError } = await supabase.from("whatsapp_reminders").update({ status: "failed", error_message: message }).eq("id", reminder.id);
      if (updateError) console.error(`reminder ${reminder.id}: failed to record 'failed' status (Twilio error) — ${updateError.message}`);
      results.push({ id: reminder.id, ok: false });
      console.log(`reminder ${reminder.id} (visit ${reminder.visit_id}, ${reminder.kind}): failed — ${message}`);
    }
  }

  return new Response(JSON.stringify({ processed: results.length, sent: results.filter((r) => r.ok).length }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
});

class TwilioError extends Error {
  status: number;
  constructor(status: number) {
    super(`Twilio error ${status}`);
    this.status = status;
  }
}

async function sendTwilioWhatsapp(params: {
  accountSid: string;
  authToken: string;
  from: string;
  toPhoneDigits: string;
  contentSid: string;
  contentVariables: Record<string, string>;
}): Promise<string> {
  const url = `https://api.twilio.com/2010-04-01/Accounts/${params.accountSid}/Messages.json`;
  const body = new URLSearchParams({
    From: params.from,
    To: `whatsapp:+${params.toPhoneDigits}`,
    ContentSid: params.contentSid,
    ContentVariables: JSON.stringify(params.contentVariables),
  });

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${params.accountSid}:${params.authToken}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  if (!res.ok) {
    // Deliberately do not read/forward res.text() — Twilio error bodies echo
    // back request parameters (including the destination phone number).
    throw new TwilioError(res.status);
  }

  const json = (await res.json()) as { sid?: string };
  return json.sid ?? "";
}
