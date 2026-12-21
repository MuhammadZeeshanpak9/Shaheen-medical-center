"use client";

import { useEffect, useState } from "react";
import { isSameKarachiDay } from "@/lib/datetime";
import { isStuckVisit, type VisitStatus } from "@/lib/visit-status";

/**
 * Addendum 23, Stage 3.2: one shared elapsed-time + status-chip component for
 * every list screen (doctor queue, reception Today's visits/Charges pending,
 * pharmacy queue, admin visits list) — previously each screen rendered its
 * own ad-hoc status text with no elapsed-time indicator at all.
 *
 * Ticks locally every 30s via a local interval that only re-renders the
 * elapsed-time string — it never refetches data, so this is purely a
 * presentation-layer clock, not a data dependency.
 */

const STATUS_CHIP: Record<VisitStatus, { label: string; className: string }> = {
  waiting: { label: "Waiting", className: "bg-amber-100 text-amber-800" },
  in_consultation: { label: "In consultation", className: "bg-blue/10 text-blue" },
  prescribed: { label: "Prescribed", className: "bg-purple-100 text-purple-800" },
  dispensed: { label: "Dispensed", className: "bg-green-100 text-green-800" },
  cancelled: { label: "Cancelled", className: "bg-navy/10 text-navy/60" },
};

/** Exported for unit testing with an injected `now`. */
export function formatElapsed(fromIso: string, now: Date = new Date()): string {
  const ms = Math.max(0, now.getTime() - new Date(fromIso).getTime());
  const totalMinutes = Math.floor(ms / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  if (days >= 1) {
    return hours > 0 ? `${days} day${days > 1 ? "s" : ""} ${hours} h` : `${days} day${days > 1 ? "s" : ""}`;
  }
  if (hours >= 1) {
    return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  }
  return `${minutes} min`;
}

/** Exported for unit testing with an injected `now`. */
export function elapsedColorClass(fromIso: string, now: Date = new Date()): string {
  const minutes = (now.getTime() - new Date(fromIso).getTime()) / 60_000;
  if (minutes >= 60) return "text-red-600";
  if (minutes >= 30) return "text-amber-700";
  return "text-green-700";
}

function StuckChip() {
  return <span className="rounded bg-red-900 px-1.5 py-0.5 text-xs font-semibold text-white">Stuck</span>;
}

/**
 * `elapsedFromIso`: `createdAt` for doctor queue / Today's open visits;
 * `prescribedAt` for pharmacy queue / Charges pending (caller picks the
 * right field — this component has no visit-shape opinion beyond the two
 * ISO strings + status it's given).
 */
export default function VisitStatusBadge({
  status,
  elapsedFromIso,
  createdAtIso,
  chargesFinalizedAt,
  dispensedAt,
  now: nowOverride,
}: {
  status: VisitStatus;
  elapsedFromIso: string;
  /** Used only for the "Previous day" tag — a visit's wait-time clock (elapsedFromIso) may differ from its creation day. */
  createdAtIso: string;
  chargesFinalizedAt?: string | null;
  dispensedAt?: string | null;
  /** Test-only override; production callers never pass this, the component ticks itself every 30s. */
  now?: Date;
}) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (nowOverride) return; // test mode: no local clock needed
    const interval = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const now = nowOverride ?? new Date();
  void tick; // re-render trigger only

  const chip = STATUS_CHIP[status];
  const isPreviousDay = !isSameKarachiDay(new Date(createdAtIso), now);
  const stuck = isStuckVisit({ status, chargesFinalizedAt, dispensedAt }, now);

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${chip.className}`}>{chip.label}</span>
      {!isTerminalForElapsed(status) && (
        <span className={`text-xs font-medium ${elapsedColorClass(elapsedFromIso, now)}`}>{formatElapsed(elapsedFromIso, now)}</span>
      )}
      {isPreviousDay && <span className="rounded bg-red-900 px-1.5 py-0.5 text-xs font-semibold text-white">Previous day</span>}
      {stuck && <StuckChip />}
    </span>
  );
}

function isTerminalForElapsed(status: VisitStatus): boolean {
  return status === "dispensed" || status === "cancelled";
}
