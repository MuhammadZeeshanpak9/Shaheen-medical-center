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
