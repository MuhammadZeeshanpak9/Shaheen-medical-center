/**
 * Cross-tab "realtime" simulation, scoped by recipient — mirrors the fact
 * that Supabase Realtime (Step 7) only delivers events to clients whose RLS
 * policy actually includes the changed row. A `reassignVisit` away from a
 * doctor does NOT notify that doctor's channel; only the newly-assigned
 * doctor and reception are notified. The old doctor's queue only notices
 * the visit is gone via its periodic refetch + ~10s poll, same as the real
 * system would behave.
 */

export type VisitEvent = {
  type: "visit_changed";
  visitId: string;
  recipients: { userIds?: string[]; roles?: Array<"admin" | "receptionist" | "doctor" | "pharmacy"> };
};

const CHANNEL_NAME = "smc_mock_realtime_v1";

let channel: BroadcastChannel | null = null;

function getChannel(): BroadcastChannel | null {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return null;
  if (!channel) channel = new BroadcastChannel(CHANNEL_NAME);
  return channel;
}

export function publishVisitEvent(event: VisitEvent): void {
  getChannel()?.postMessage(event);
}

/** Subscribes, filtering to events scoped to this user/role. Returns an unsubscribe function. */
export function subscribeToVisitEvents(
  self: { userId: string; role: "admin" | "receptionist" | "doctor" | "pharmacy" },
  onEvent: (event: VisitEvent) => void,
): () => void {
  const ch = getChannel();
  if (!ch) return () => {};

  const handler = (message: MessageEvent<VisitEvent>) => {
    const event = message.data;
    const { userIds, roles } = event.recipients;
    const matchesUser = userIds?.includes(self.userId) ?? false;
    const matchesRole = roles?.includes(self.role) ?? false;
    if (matchesUser || matchesRole) onEvent(event);
  };

  ch.addEventListener("message", handler);
  return () => ch.removeEventListener("message", handler);
}
