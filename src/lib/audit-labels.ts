/**
 * Addendum 23, Phase 2, Stage 6: human labels for audit_log action strings.
 * Built from every `write_audit_log(..., 'action', ...)` literal across
 * supabase/migrations/*.sql (see the completeness test in
 * audit-labels.test.ts, which scans the migrations and fails if any action
 * string here is missing), plus a few mock-only actions (user management,
 * a legacy walk-in service action) that have no SQL-side RPC.
 */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  charges_finalized: "Charges finalized",
  charges_reopened: "Charges reopened",
  charges_saved: "Charges saved",
  dispense_price_override: "Dispense price override",
  list_item_added: "List item added",
  list_item_deactivated: "List item deactivated",
  list_item_renamed: "List item renamed",
  medicine_created: "Medicine created",
  medicine_pack_sizes_updated: "Medicine pack sizes updated",
  medicine_repriced: "Medicine repriced",
  patient_created: "Patient created",
  patient_history_viewed: "Patient history viewed",
  patient_updated: "Patient updated",
  pending_balance_written_off: "Pending balance written off",
  pending_payment_received: "Pending payment received",
  pharmacy_medicines_added: "Pharmacy-added medicines",
  settings_updated: "Settings updated",
  stock_adjusted: "Stock adjusted",
  stock_in: "Stock received",
  test_price_changed: "Test price changed",
  test_price_updated: "Test price updated",
  tests_imported: "Tests imported",
  visit_cancelled: "Visit cancelled",
  visit_created: "Visit created",
  visit_dispensed: "Visit dispensed",
  visit_fee_updated: "Visit fee updated",
  visit_finished: "Visit finished",
  visit_reassigned: "Visit reassigned",
  visit_reopened: "Visit reopened",
  visit_started: "Visit started",
  walkin_bill_created: "Walk-in bill created",
  walkin_bill_voided: "Walk-in bill voided",
  walkin_service_created: "Walk-in service created",
  walkin_service_deactivated: "Walk-in service deactivated",
  walkin_service_reactivated: "Walk-in service reactivated",
  walkin_service_renamed: "Walk-in service renamed",
  walkin_service_repriced: "Walk-in service repriced",
  // Mock-only (no SQL-side RPC backs these):
  user_created: "User created",
  user_deactivated: "User deactivated",
  user_password_reset: "User password reset",
  user_reactivated: "User reactivated",
  user_role_changed: "User role changed",
  walkin_service_price_overridden: "Walk-in service price overridden",
};

/** Readable fallback for any action string not in the map above: snake_case → "Snake case". */
export function auditActionLabel(action: string): string {
  const known = AUDIT_ACTION_LABELS[action];
  if (known) return known;
  const words = action.split("_").filter(Boolean);
  if (words.length === 0) return action;
  return words.map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(" ");
}
