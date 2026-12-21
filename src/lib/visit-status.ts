/**
 * Visit status transition matrix — the single conceptual source of truth
 * mirrored (not duplicated ad hoc) by the Postgres BEFORE UPDATE trigger in Step 7.
 */

export type VisitStatus = "waiting" | "in_consultation" | "prescribed" | "dispensed" | "cancelled";

const TRANSITIONS: Record<VisitStatus, VisitStatus[]> = {
  waiting: ["in_consultation", "cancelled"],
  in_consultation: ["prescribed", "cancelled"],
  prescribed: ["in_consultation", "dispensed", "cancelled"], // in_consultation via reopenVisit
  dispensed: [],
  cancelled: [],
};

export function isValidTransition(from: VisitStatus, to: VisitStatus): boolean {
  if (from === to) return false;
  return TRANSITIONS[from].includes(to);
}

export function canCancel(status: VisitStatus): boolean {
  return status === "waiting" || status === "in_consultation" || status === "prescribed";
}

export function canReopen(status: VisitStatus): boolean {
  return status === "prescribed";
}

export function isTerminal(status: VisitStatus): boolean {
  return status === "dispensed" || status === "cancelled";
}

const STUCK_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Amendment G8: report-only marker, no behavior change. A `prescribed` visit
 * whose charges are finalized can no longer be cancelled or reopened
 * (CHARGES_LOCKED in cancel_visit/reopen_visit, migration 0006) — pharmacy
 * dispensing it is still the one way out, so this isn't a true deadlock, but
 * once it sits for over a day with nobody dispensing, it's worth flagging.
 */
export function isStuckVisit(
  visit: { status: VisitStatus; chargesFinalizedAt?: string | null; dispensedAt?: string | null },
  now: Date = new Date(),
): boolean {
  if (visit.status !== "prescribed" || !visit.chargesFinalizedAt || visit.dispensedAt) return false;
  return now.getTime() - new Date(visit.chargesFinalizedAt).getTime() > STUCK_AGE_MS;
}
