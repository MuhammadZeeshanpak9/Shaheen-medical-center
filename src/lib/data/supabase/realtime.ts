"use client";

/**
 * Real-adapter counterpart to src/lib/data/mock/realtime.ts's
 * subscribeToVisitEvents — same signature, same "just tells the caller to
 * refetch" contract, so src/lib/data/mock/useContractQuery.ts can be pointed
 * at either implementation without any portal page changing shape.
 *
 * Addendum 13, item 2: pharmacy has no base-table SELECT on `visits` (see
 * migration 0017's pharmacy_visit_view), so Postgres Changes — which is itself
 * gated by the subscribing role's own table SELECT privilege/RLS, per
 * https://supabase.com/docs/guides/realtime/subscribing-to-database-changes —
 * would silently deliver zero events to a pharmacy session. Doctor and
 * reception/admin keep postgres_changes on `visits` (they have real
 * base-table SELECT via RLS). Pharmacy instead subscribes to a private
 * Broadcast channel ("pharmacy-queue") that a trigger on `visits` sends to
 * directly (migration 0017's broadcast_visit_change_to_pharmacy trigger),
 * carrying only { visit_id, status } — see
 * https://supabase.com/docs/guides/realtime/broadcast and
 * https://supabase.com/docs/guides/realtime/authorization for the private-
 * channel + RLS-on-realtime.messages model this relies on.
 *
 * Every event, from either path, is treated purely as a "something changed,
 * refetch now" signal — the payload itself is never read as the data.
 *
 * Addendum 18, item 4: with the project's "Allow public access to channels"
 * setting OFF, Supabase rejects ANY channel join that isn't `private: true`
 * (error PrivateOnly) and checks every such join against RLS policies on
 * realtime.messages — this applies to postgres_changes channels too, not
 * just Broadcast. The doctor/reception/admin `visits-changes-*` channel below
 * is therefore private too now, backed by a new RLS policy on
 * realtime.messages (migration 0030) mirroring 0017's pharmacy-queue policy.
 * An explicit `setAuth()` is awaited before every subscribe on both channels
 * as defense in depth, in addition to supabase-js's own automatic
 * onAuthStateChange-driven setAuth wiring.
 *
 * Addendum 18b, item 1: subscribe() previously fired inside a
 * `setAuth().then(...)` callback with no coordination against the returned
 * cleanup function, which calls removeChannel() synchronously and
 * independently. If cleanup ran before setAuth() resolved (React Strict
 * Mode's double-invoke, or fast navigation), subscribe() still fired
 * afterward on an already-removed channel, leaving a live "ghost" channel on
 * the same topic as any replacement — which can make the server drop or
 * flap the real subscription. Each call now tracks its own `cancelled` flag,
 * set by cleanup before removeChannel(), and checked first inside the
 * setAuth().then() fulfillment handler. setAuth() is awaited via the
 * two-argument `.then(onFulfilled, onRejected)` form rather than
 * `.then().catch()`, so an exception thrown by subscribe() itself (inside
 * onFulfilled) is never mislabelled as a setAuth failure — onRejected only
 * ever fires for a real setAuth() rejection.
 */

import { createClient } from "@/lib/supabase/client";
import type { VisitEvent } from "../mock/realtime";

export type { VisitEvent };

type Role = "admin" | "receptionist" | "doctor" | "pharmacy";

function logChannelStatus(kind: "visits" | "pharmacy-queue", status: string) {
  if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
    // One line, channel kind + status only — never a user id, name, or
    // payload. The ~10s polling fallback keeps the screen eventually-correct
    // regardless, so this is never surfaced to the end user.
    console.debug(`[realtime] channel "${kind}" status: ${status}`);
  }
}

export function subscribeToVisitEvents(self: { userId: string; role: Role }, onEvent: (event: VisitEvent) => void): () => void {
  const supabase = createClient();

  if (self.role === "pharmacy") {
    // Private Broadcast channel — requires realtime.setAuth() for the RLS
    // policy on realtime.messages to recognize this session (see migration
    // 0017's "authenticated pharmacy/admin can receive pharmacy-queue
    // broadcasts" policy).
    const channel = supabase.channel("pharmacy-queue", { config: { private: true } });
    channel.on("broadcast", { event: "visit_changed" }, (payload) => {
      const visitId = (payload.payload as { visit_id?: string } | undefined)?.visit_id;
      if (!visitId) return;
      onEvent({ type: "visit_changed", visitId, recipients: { roles: ["pharmacy"] } });
    });
    let cancelled = false;
    void supabase.realtime.setAuth().then(
      () => {
        if (cancelled) return;
        channel.subscribe((status) => logChannelStatus("pharmacy-queue", status));
      },
      () => {
        // A real setAuth() rejection — never an id, name, token, error body,
        // or payload. The ~10s polling fallback keeps the screen correct.
        console.debug('[realtime] setAuth failed for channel "pharmacy-queue"');
      },
    );
    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }

  // Doctor/reception/admin: postgres_changes on visits, now also private
  // (see header note) and backed by migration 0030's RLS policy on
  // realtime.messages for the 'visits-changes-<userId>' topic. Each role
  // still has base-table SELECT via RLS (is_own_visit() for doctor;
  // visits_select_reception_admin for reception/admin), so RLS-gated
  // delivery is layered twice (realtime.messages + the visits table itself)
  // — the client-side doctor-ownership check below remains only a redundant-
  // refetch optimization, not a security control.
  const channel = supabase
    .channel(`visits-changes-${self.userId}`, { config: { private: true } })
    .on("postgres_changes", { event: "*", schema: "public", table: "visits" }, (payload) => {
      const row = (payload.new ?? payload.old) as { id?: string; doctor_id?: string } | null;
      const visitId = row?.id;
      if (!visitId) return;
      if (self.role === "doctor") {
        // Narrow to this doctor's own visits client-side too — RLS already
        // prevents receiving anyone else's row, but a reassignment away from
        // this doctor still arrives as the "old" row briefly, so don't act
        // on rows that no longer belong to this doctor.
        if (row?.doctor_id && row.doctor_id !== self.userId) return;
      }
      onEvent({ type: "visit_changed", visitId, recipients: { roles: [self.role] } });
    });

  let cancelled = false;
  void supabase.realtime.setAuth().then(
    () => {
      if (cancelled) return;
      channel.subscribe((status) => logChannelStatus("visits", status));
    },
    () => {
      console.debug('[realtime] setAuth failed for channel "visits"');
    },
  );

  return () => {
    cancelled = true;
    supabase.removeChannel(channel);
  };
}
