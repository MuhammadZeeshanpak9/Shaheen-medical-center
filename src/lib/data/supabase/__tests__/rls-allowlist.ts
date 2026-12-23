import type { Role } from "@/lib/data/contract";

/**
 * Addendum 23, Stage 0b. Typed allowlist derived directly from
 * docs/ROLE_ACCESS_MATRIX.md — every (role, table/view/RPC) pair the real
 * RLS policies/GRANTs in migrations 0001-0030 actually permit. The
 * rls-faithful-guard test's recording fake Supabase client denies anything
 * not listed here, for the given role, exactly the way Postgres RLS would.
 */
export const TABLE_ALLOWLIST: Record<string, Role[]> = {
  profiles: ["admin"], // profiles_select_own_or_admin's admin branch; "own row" is handled separately by the fake (see rls-fake-client.ts)
  patients: ["receptionist", "admin", "doctor"], // doctor is own-patients-only (RLS-enforced server-side); admin/receptionist unconditional
  pharmacy_patient_view: ["pharmacy", "admin"],
  visits: ["receptionist", "admin", "doctor"], // pharmacy has NO base-table SELECT on visits since 0017
  pharmacy_visit_view: ["pharmacy", "admin"],
  visit_symptoms: ["receptionist", "admin", "doctor", "pharmacy"], // readable by whoever can read the parent visit
  visit_diagnoses: ["receptionist", "admin", "doctor", "pharmacy"],
  // Addendum 27 correction: pharmacy has NO base-table SELECT on visit_tests
  // — migration 0017 dropped visits_select_pharmacy_scoped, and visit_tests
  // was never given its own pharmacy-scoped policy the way visit_medicines
  // was. Pharmacy reads a visit's prescribed tests only through the new
  // pharmacy_visit_tests RPC (see RPC_ALLOWLIST below), never this table.
  visit_tests: ["receptionist", "admin", "doctor"],
  visit_medicines: ["receptionist", "admin", "doctor", "pharmacy"],
  visit_charges: ["receptionist", "admin", "doctor"], // pharmacy has NO select grant on visit_charges
  bills: ["receptionist", "admin", "pharmacy"], // narrowed by bill_type inside real RLS; the fake treats role-eligibility only
  pharmacy_bill_view: ["pharmacy", "admin"],
  bill_items: ["receptionist", "admin", "pharmacy"],
  bill_voids: ["pharmacy", "admin"],
  medicines: ["receptionist", "admin", "doctor", "pharmacy"], // medicines_select_all
  symptoms: ["receptionist", "admin", "doctor", "pharmacy"],
  diagnoses: ["receptionist", "admin", "doctor", "pharmacy"],
  tests: ["receptionist", "admin", "doctor", "pharmacy"],
  clinical_signs: ["receptionist", "admin", "doctor", "pharmacy"],
  app_settings: ["receptionist", "admin", "doctor", "pharmacy"],
  audit_log: ["admin"],
  walkin_services: ["pharmacy", "admin"],
  stock_movements: ["pharmacy", "admin"],
  whatsapp_reminders: ["admin"],
};

/**
 * RPCs are SECURITY DEFINER — they bypass RLS internally and do their own
 * role check in the function body — so "allowed" here means "the function's
 * own check permits this role", not an RLS policy. Kept in the same shape as
 * TABLE_ALLOWLIST so the fake client can check both uniformly.
 */
export const RPC_ALLOWLIST: Record<string, Role[]> = {
  register_patient_and_visit: ["receptionist", "admin"],
  create_visit_for_patient: ["receptionist", "admin"],
  update_patient: ["receptionist", "admin"],
  start_consultation: ["doctor"],
  finish_visit: ["doctor"],
  update_consultation_fee: ["doctor", "receptionist", "admin"],
  reopen_visit: ["receptionist", "admin"],
  cancel_visit: ["receptionist", "admin", "doctor"],
  reassign_visit: ["receptionist", "admin"],
  autosave_visit_vitals: ["doctor"],
  save_visit_charges: ["receptionist", "admin"],
  finalize_charges: ["receptionist", "admin"],
  reopen_charges: ["receptionist", "admin"],
  dispense_visit: ["pharmacy", "admin"],
  stock_in: ["pharmacy", "admin"],
  adjust_stock: ["pharmacy", "admin"],
  create_medicine: ["admin"],
  add_list_item: ["admin"],
  rename_list_item: ["admin"],
  update_test_price: ["admin"],
  deactivate_list_item: ["admin"],
  update_settings: ["admin"],
  create_walkin_bill: ["pharmacy", "admin"],
  void_walkin_bill: ["pharmacy", "admin"],
  create_walkin_service: ["admin"],
  rename_walkin_service: ["admin"],
  reprice_walkin_service: ["admin"],
  deactivate_walkin_service: ["admin"],
  reactivate_walkin_service: ["admin"],
  get_patient_history: ["doctor", "receptionist", "admin"],
  mark_patient_history_viewed: ["doctor", "receptionist", "admin"],
  doctor_visit_stats: ["doctor", "admin"],
  get_balance: ["receptionist", "admin", "pharmacy"],
  receive_pending_payment: ["receptionist", "admin", "pharmacy"],
  write_off_pending: ["receptionist", "admin", "pharmacy"],
  get_visit_medicine_balance: ["pharmacy", "admin"],
  receive_medicine_payment_for_visit: ["pharmacy", "admin"],
  get_visit_ledger_summary: ["pharmacy", "admin"], // reception/doctor never call this — see getBill's role branch
  get_walkin_ledger_summary: ["pharmacy", "admin"],
  list_receivables: ["admin"],
  list_receivable_entries: ["receptionist", "admin", "pharmacy"],
  // Addendum 23, Stage 1.1/Amendment G5: list_doctors(p_include_inactive).
  list_doctors: ["admin", "receptionist", "doctor"],
  // Addendum 23, Stage 1.5/D: update_medicine_pack_sizes(p_rows).
  update_medicine_pack_sizes: ["admin"],
  // Addendum 23, Phase 2, Stage 4: list_doctor_seen_patients(p_doctor_id) —
  // doctor-own-scope-only + admin, same role set as doctor_visit_stats
  // (NOT get_patient_history's wider set, since this RPC decides which
  // patient ids a doctor may discover, unlike the detail view).
  list_doctor_seen_patients: ["doctor", "admin"],
  // Addendum 23, Phase 2, Stage 6: list_audit_log_readable(p_from, p_to,
  // p_actor, p_action, p_limit) — admin-only, same role set as audit_log
  // itself.
  list_audit_log_readable: ["admin"],
  // Addendum 27: a brand-new, deliberately narrow read path — pharmacy has
  // no other way to read visit_tests at all (see the TABLE_ALLOWLIST
  // correction above). Self-contained SECURITY DEFINER, own role+scope check.
  pharmacy_visit_tests: ["pharmacy", "admin"],
};
