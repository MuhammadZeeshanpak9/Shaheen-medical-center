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
 */

import { createClient } from "@/lib/supabase/client";
import type { VisitEvent } from "../mock/realtime";

export type { VisitEvent };

type Role = "admin" | "receptionist" | "doctor" | "pharmacy";

export function subscribeToVisitEvents(self: { userId: string; role: Role }, onEvent: (event: VisitEvent) => void): () => void {
  const supabase = createClient();

  if (self.role === "pharmacy") {
    // Private Broadcast channel — requires realtime.setAuth() for the RLS
    // policy on realtime.messages to recognize this session (see migration
    // 0017's "authenticated pharmacy/admin can receive pharmacy-queue
    // broadcasts" policy). supabase-js keeps the session's access token in
    // sync automatically via onAuthStateChange once a session exists.
    const channel = supabase.channel("pharmacy-queue", { config: { private: true } });
    channel.on("broadcast", { event: "visit_changed" }, (payload) => {
      const visitId = (payload.payload as { visit_id?: string } | undefined)?.visit_id;
      if (!visitId) return;
      onEvent({ type: "visit_changed", visitId, recipients: { roles: ["pharmacy"] } });
    });
    channel.subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }

  // Doctor/reception/admin: postgres_changes on visits. Each of these roles
  // has base-table SELECT via RLS (is_own_visit() for doctor;
  // visits_select_reception_admin for reception/admin), so Realtime's own
  // RLS-gated delivery already scopes events correctly per
  // https://supabase.com/docs/guides/realtime/subscribing-to-database-changes
  // — no further client-side filtering is a security control, it's only
  // used here to avoid redundant refetches from events this session doesn't
  // care about.
  const channel = supabase
    .channel(`visits-changes-${self.userId}`)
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
    })
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}
