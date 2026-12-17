import type { Result } from "@/lib/data/contract";

/**
 * Addendum 19, item 3: several visit-lifecycle actions (finish, reopen,
 * cancel, reassign, finalize charges, dispense, receive payment) can fail
 * with INVALID_TRANSITION/CHARGES_LOCKED/FORBIDDEN when a repeat click or a
 * stale queue snapshot sends the same request twice. The adapter's own
 * Result.message (e.g. "cannot move visit from prescribed to prescribed.")
 * is accurate but reads like a database error, not something a reception/
 * pharmacy/doctor user should see. This maps the common cases to one clear
 * sentence; anything not recognized falls back to the original message
 * unchanged, so nothing is ever silently swallowed.
 */
export function friendlyErrorMessage(result: Extract<Result<unknown>, { ok: false }>): string {
  if (result.code === "INVALID_TRANSITION") {
    return "This action can't be completed because the visit's status has already changed — the screen will refresh with the current status.";
  }
  if (result.code === "CHARGES_LOCKED") {
    return "Charges for this visit have already been finalized. Ask reception to reopen charges first.";
  }
  if (result.code === "BILL_ALREADY_VOIDED") {
    return "This bill has already been voided.";
  }
  if (result.code === "FORBIDDEN") {
    return "You don't have permission to do that.";
  }
  return result.message;
}
