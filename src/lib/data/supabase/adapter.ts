"use client";

import type {
  AppSettings,
  AuditLogRow,
  Bill,
  BillItem,
  ChargesSummary,
  DataContract,
  ListItem,
  Medicine,
  Paginated,
  PaginationParams,
  Patient,
  PharmacyPatientView,
  Result,
  UserProfile,
  Visit,
  VisitChargeLine,
} from "@/lib/data/contract";
import { createClient } from "@/lib/supabase/client";
import { mapPostgresError, ok } from "./error-mapping";

// Lazily instantiated: this module is statically imported by src/lib/data/index.ts
// even when NEXT_PUBLIC_DATA_MODE=mock, so creating the client eagerly at module
// scope would throw (missing Supabase env vars) in every mock-mode build/run.
let _supabase: ReturnType<typeof createClient> | null = null;
function getSupabase() {
  if (!_supabase) _supabase = createClient();
  return _supabase;
}
const supabase = new Proxy({} as ReturnType<typeof createClient>, {
  get(_target, prop, receiver) {
    return Reflect.get(getSupabase(), prop, receiver);
  },
});

async function currentUser(): Promise<UserProfile | null> {
  const result = await supabaseAdapter.getCurrentUser();
  return result.ok ? result.data : null;
}

function paginationRange(pagination?: PaginationParams): { from: number; to: number; page: number; pageSize: number } {
  const page = pagination?.page ?? 1;
  const pageSize = pagination?.pageSize ?? 20;
  const from = (page - 1) * pageSize;
  return { from, to: from + pageSize - 1, page, pageSize };
}

function toPaginated<T>(items: T[], total: number, page: number, pageSize: number): Paginated<T> {
  return { items, total, page, pageSize };
}

// ---------------------------------------------------------------------------
// Row -> contract mappers
// ---------------------------------------------------------------------------

function mapProfile(row: Record<string, unknown>): UserProfile {
  return {
    id: row.id as string,
    username: row.username as string,
    fullName: row.full_name as string,
    role: row.role as UserProfile["role"],
    designation: (row.designation as string) ?? undefined,
    isActive: row.is_active as boolean,
    createdAt: row.created_at as string,
  };
}

function mapPatient(row: Record<string, unknown>): Patient {
  return {
    id: row.id as string,
    patientCode: row.patient_code as string,
    fullName: row.full_name as string,
    phone: row.phone as string,
    phoneDisplay: row.phone_display as string,
    age: (row.age as number) ?? undefined,
    gender: (row.gender as Patient["gender"]) ?? undefined,
    address: (row.address as string) ?? undefined,
    createdAt: row.created_at as string,
  };
}

function mapPharmacyPatient(row: Record<string, unknown>): PharmacyPatientView {
  return { id: row.id as string, patientCode: row.patient_code as string, fullName: row.full_name as string };
}

function mapListItem(row: Record<string, unknown>): ListItem {
  return {
    id: row.id as string,
    code: row.code as string,
    name: row.name as string,
    isActive: row.is_active as boolean,
    pricePerTest: row.price_per_test === undefined ? undefined : (row.price_per_test as number | null),
  };
}

function mapMedicine(row: Record<string, unknown>): Medicine {
  return {
    id: row.id as string,
    code: row.code as string,
    name: row.name as string,
    company: (row.company as string) ?? undefined,
    unitsPerPack: row.units_per_pack as number,
    pricePerUnit: Number(row.price_per_unit),
    stockOnHand: Number(row.stock_on_hand),
    isActive: row.is_active as boolean,
  };
}

async function mapVisit(row: Record<string, unknown>): Promise<Visit> {
  const visitId = row.id as string;
  const [symptomsRes, diagnosesRes, testsRes, medicinesRes] = await Promise.all([
    supabase.from("visit_symptoms").select("symptom_id").eq("visit_id", visitId),
    supabase.from("visit_diagnoses").select("diagnosis_id").eq("visit_id", visitId),
    supabase.from("visit_tests").select("test_id").eq("visit_id", visitId),
    supabase.from("visit_medicines").select("*, medicines(name)").eq("visit_id", visitId),
  ]);

  return {
    id: visitId,
    patientId: row.patient_id as string,
    doctorId: (row.doctor_id as string) ?? null,
    createdBy: row.created_by as string,
    status: row.status as Visit["status"],
    consultationFee: row.consultation_fee === undefined ? 0 : Number(row.consultation_fee),
    vitals: (row.vitals as Record<string, number>) ?? undefined,
    symptomIds: (symptomsRes.data ?? []).map((r) => r.symptom_id as string),
    diagnosisIds: (diagnosesRes.data ?? []).map((r) => r.diagnosis_id as string),
    testIds: (testsRes.data ?? []).map((r) => r.test_id as string),
    medicines: (medicinesRes.data ?? []).map((m) => ({
      id: m.id as string,
      medicineId: (m.medicine_id as string) ?? null,
      medicineName: (m.medicines as unknown as { name: string } | null)?.name ?? (m.custom_text as string) ?? "",
      customText: (m.custom_text as string) ?? null,
      quantity: Number(m.quantity),
      isPack: m.is_pack as boolean,
      instructions: (m.instructions as string) ?? undefined,
    })),
    createdAt: row.created_at as string,
    prescribedAt: (row.prescribed_at as string) ?? undefined,
    dispensedAt: (row.dispensed_at as string) ?? undefined,
    cancelledAt: (row.cancelled_at as string) ?? undefined,
    cancelReason: (row.cancel_reason as string) ?? undefined,
    chargesFinalizedAt: (row.charges_finalized_at as string) ?? undefined,
    chargesFinalizedBy: (row.charges_finalized_by as string) ?? undefined,
    receiptNumber: (row.receipt_number as string) ?? undefined,
    receiptRevision: row.receipt_revision === undefined || row.receipt_revision === null ? undefined : Number(row.receipt_revision),
  };
}

function mapChargeLine(row: Record<string, unknown>): VisitChargeLine {
  return {
    id: row.id as string,
    visitId: row.visit_id as string,
    lineType: row.line_type as VisitChargeLine["lineType"],
    description: row.description as string,
    amount: row.amount === null || row.amount === undefined ? undefined : Number(row.amount),
    testId: (row.test_id as string) ?? null,
    customText: (row.custom_text as string) ?? null,
    sortOrder: row.sort_order as number,
  };
}

async function chargesSummaryFor(visitId: string): Promise<Result<ChargesSummary>> {
  const { data: lines, error } = await supabase.from("visit_charges").select("*").eq("visit_id", visitId).order("sort_order");
  if (error) return mapPostgresError(error);
  const { data: visitRow } = await supabase.from("visits").select("charges_finalized_at").eq("id", visitId).maybeSingle();
  const mapped = (lines ?? []).map(mapChargeLine);
  return ok({
    visitId,
    lines: mapped,
    total: Math.round(mapped.reduce((sum, l) => sum + (l.amount ?? 0), 0) * 100) / 100,
    finalized: !!visitRow?.charges_finalized_at,
  });
}

export const supabaseAdapter: DataContract = {
  // -------------------------------------------------------------------
  // Auth
  // -------------------------------------------------------------------
  async getCurrentUser() {
    const { data: userRes } = await supabase.auth.getUser();
    if (!userRes.user) return ok(null);
    const { data: profile, error } = await supabase.from("profiles").select("*").eq("id", userRes.user.id).maybeSingle();
    if (error) return mapPostgresError(error);
    if (!profile || !profile.is_active) return ok(null);
    return ok(mapProfile(profile));
  },

  async signIn(username, password) {
    const normalized = username.trim().toLowerCase();
    const email = `${normalized}@staff.shaheen.local`;
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) return { ok: false, code: "VALIDATION_ERROR", message: "Invalid username or password." };
    const { data: userRes } = await supabase.auth.getUser();
    const { data: profile, error: profileError } = await supabase.from("profiles").select("*").eq("id", userRes.user!.id).maybeSingle();
    if (profileError || !profile) return { ok: false, code: "UNAUTHENTICATED", message: "No profile found for this account." };
    if (!profile.is_active) {
      await supabase.auth.signOut();
      return { ok: false, code: "FORBIDDEN", message: "This account has been deactivated." };
    }
    return ok(mapProfile(profile));
  },

  async signOut() {
    await supabase.auth.signOut();
    return ok(undefined);
  },

  // -------------------------------------------------------------------
  // Patients
  // -------------------------------------------------------------------
  async searchPatients(query, pagination) {
    const { from, to, page, pageSize } = paginationRange(pagination);
    const current = await currentUser();
    const isPharmacy = current?.role === "pharmacy";
    const table = isPharmacy ? "pharmacy_patient_view" : "patients";

    const q = query.trim();
    let builder = supabase.from(table).select("*", { count: "exact" });
    if (/^smc/i.test(q) || (/^\d+$/.test(q) && q.length <= 6)) {
      const normalizedCode = q.toUpperCase().startsWith("SMC") ? q.toUpperCase() : `SMC-${q.padStart(6, "0")}`;
      builder = builder.ilike("patient_code", normalizedCode);
    } else {
      builder = isPharmacy ? builder.ilike("full_name", `%${q}%`) : builder.ilike("phone", `%${q.replace(/\D/g, "")}%`);
    }
    const { data, error, count } = await builder.range(from, to);
    if (error) return mapPostgresError(error);
    const items = isPharmacy ? (data ?? []).map(mapPharmacyPatient) : (data ?? []).map(mapPatient);
    return ok(toPaginated(items, count ?? items.length, page, pageSize));
  },

  async getPatient(id) {
    const current = await currentUser();
    const isPharmacy = current?.role === "pharmacy";
    const table = isPharmacy ? "pharmacy_patient_view" : "patients";
    const { data, error } = await supabase.from(table).select("*").eq("id", id).maybeSingle();
    if (error) return mapPostgresError(error);
    if (!data) return { ok: false, code: "NOT_FOUND", message: "Patient not found." };
    return ok(isPharmacy ? mapPharmacyPatient(data) : mapPatient(data));
  },

  async updatePatient(id, input) {
    const { error } = await supabase
      .from("patients")
      .update({
        full_name: input.fullName,
        age: input.age,
        gender: input.gender,
        address: input.address,
        ...(input.phone ? { phone_display: input.phone } : {}),
      })
      .eq("id", id);
    if (error) return mapPostgresError(error);
    const { data, error: readError } = await supabase.from("patients").select("*").eq("id", id).maybeSingle();
    if (readError || !data) return { ok: false, code: "NOT_FOUND", message: "Patient not found." };
    return ok(mapPatient(data));
  },

  async getPatientVisitHistory(patientId, pagination) {
    const { from, to, page, pageSize } = paginationRange(pagination);
    const { data, error, count } = await supabase
      .from("visits")
      .select("*", { count: "exact" })
      .eq("patient_id", patientId)
      .order("created_at", { ascending: false })
      .range(from, to);
    if (error) return mapPostgresError(error);
    const items = await Promise.all((data ?? []).map(mapVisit));
    return ok(toPaginated(items, count ?? items.length, page, pageSize));
  },

  // -------------------------------------------------------------------
  // Visits
  // -------------------------------------------------------------------
  async registerPatientAndVisit(input) {
    const { data, error } = await supabase.rpc("register_patient_and_visit", {
      p_full_name: input.fullName,
      p_phone: input.phone,
      p_age: input.age ?? null,
      p_gender: input.gender ?? null,
      p_address: input.address ?? null,
      p_doctor_id: input.doctorId,
      p_consultation_fee: input.consultationFee,
    });
    if (error) return mapPostgresError(error);
    const row = Array.isArray(data) ? data[0] : data;
    const [patientRes, visitRes] = await Promise.all([
      supabase.from("patients").select("*").eq("id", row.patient_id).maybeSingle(),
      supabase.from("visits").select("*").eq("id", row.visit_id).maybeSingle(),
    ]);
    if (!patientRes.data || !visitRes.data) return { ok: false, code: "UNKNOWN_ERROR", message: "Failed to load created records." };
    return ok({ patient: mapPatient(patientRes.data), visit: await mapVisit(visitRes.data) });
  },

  async createVisitForPatient(patientId, doctorId, consultationFee) {
    const { data, error } = await supabase.rpc("create_visit_for_patient", {
      p_patient_id: patientId,
      p_doctor_id: doctorId,
      p_consultation_fee: consultationFee,
    });
    if (error) return mapPostgresError(error);
    const { data: visitRow, error: readError } = await supabase.from("visits").select("*").eq("id", data).maybeSingle();
    if (readError || !visitRow) return { ok: false, code: "UNKNOWN_ERROR", message: "Failed to load created visit." };
    return ok(await mapVisit(visitRow));
  },

  async getVisit(visitId) {
    const current = await currentUser();
    const table = current?.role === "pharmacy" ? "pharmacy_visit_view" : "visits";
    const { data, error } = await supabase.from(table).select("*").eq("id", visitId).maybeSingle();
    if (error) return mapPostgresError(error);
    if (!data) return { ok: false, code: "FORBIDDEN", message: "Visit not found or not visible to you." };
    return ok(await mapVisit(data));
  },

  async getTodayVisits(pagination) {
    const { from, to, page, pageSize } = paginationRange(pagination);
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const { data, error, count } = await supabase
      .from("visits")
      .select("*", { count: "exact" })
      .gte("created_at", startOfDay.toISOString())
      .order("created_at", { ascending: false })
      .range(from, to);
    if (error) return mapPostgresError(error);
    const items = await Promise.all((data ?? []).map(mapVisit));
    return ok(toPaginated(items, count ?? items.length, page, pageSize));
  },

  async getDoctorQueue(doctorId) {
    const { data, error } = await supabase.from("visits").select("*").eq("doctor_id", doctorId).in("status", ["waiting", "in_consultation"]);
    if (error) return mapPostgresError(error);
    return ok(await Promise.all((data ?? []).map(mapVisit)));
  },

  async startConsultation(visitId) {
    const { error } = await supabase.rpc("start_consultation", { p_visit_id: visitId });
    if (error) return mapPostgresError(error);
    const { data } = await supabase.from("visits").select("*").eq("id", visitId).maybeSingle();
    return ok(await mapVisit(data!));
  },

  async finishVisit(visitId, input) {
    const { error } = await supabase.rpc("finish_visit", {
      p_visit_id: visitId,
      p_vitals: input.vitals ?? null,
      p_symptom_ids: input.symptomIds,
      p_diagnosis_ids: input.diagnosisIds,
      p_test_ids: input.testIds,
      p_medicines: input.medicines.map((m) => ({ medicineId: m.medicineId, customText: m.customText, quantity: m.quantity, isPack: m.isPack, instructions: m.instructions })),
    });
    if (error) return mapPostgresError(error);
    const { data } = await supabase.from("visits").select("*").eq("id", visitId).maybeSingle();
    return ok(await mapVisit(data!));
  },

  async updateConsultationFee(visitId, fee) {
    const { error } = await supabase.rpc("update_consultation_fee", { p_visit_id: visitId, p_fee: fee });
    if (error) return mapPostgresError(error);
    const { data } = await supabase.from("visits").select("*").eq("id", visitId).maybeSingle();
    return ok(await mapVisit(data!));
  },

  async reopenVisit(visitId) {
    const { error } = await supabase.rpc("reopen_visit", { p_visit_id: visitId });
    if (error) return mapPostgresError(error);
    const { data } = await supabase.from("visits").select("*").eq("id", visitId).maybeSingle();
    return ok(await mapVisit(data!));
  },

  async cancelVisit(visitId, reason) {
    const { error } = await supabase.rpc("cancel_visit", { p_visit_id: visitId, p_reason: reason });
    if (error) return mapPostgresError(error);
    const { data } = await supabase.from("visits").select("*").eq("id", visitId).maybeSingle();
    return ok(await mapVisit(data!));
  },

  async reassignVisit(visitId, newDoctorId) {
    const { error } = await supabase.rpc("reassign_visit", { p_visit_id: visitId, p_new_doctor_id: newDoctorId });
    if (error) return mapPostgresError(error);
    const { data } = await supabase.from("visits").select("*").eq("id", visitId).maybeSingle();
    return ok(await mapVisit(data!));
  },

  async autosaveVisitDraft(visitId, partial) {
    // Autosave writes directly to a draft shape; vitals/symptom/diagnosis/test/medicine
    // selections are only durably committed by finishVisit's RPC. Here we persist the
    // vitals column directly (allowed by the visits_write_staff policy for the owning
    // doctor) and keep symptom/diagnosis/test/medicine selections client-side until Finish,
    // matching the mock's draft-until-finish semantics for everything except vitals.
    if (partial.vitals) {
      const { error } = await supabase.from("visits").update({ vitals: partial.vitals }).eq("id", visitId);
      if (error) return mapPostgresError(error);
    }
    const { data, error: readError } = await supabase.from("visits").select("*").eq("id", visitId).maybeSingle();
    if (readError || !data) return { ok: false, code: "NOT_FOUND", message: "Visit not found." };
    return ok(await mapVisit(data));
  },

  // -------------------------------------------------------------------
  // Reception charges
  // -------------------------------------------------------------------
  async getChargesPendingVisits(pagination) {
    const { from, to, page, pageSize } = paginationRange(pagination);
    const { data, error, count } = await supabase
      .from("visits")
      .select("*", { count: "exact" })
      .eq("status", "prescribed")
      .is("charges_finalized_at", null)
      .order("prescribed_at")
      .range(from, to);
    if (error) return mapPostgresError(error);
    const items = await Promise.all((data ?? []).map(mapVisit));
    return ok(toPaginated(items, count ?? items.length, page, pageSize));
  },

  async getVisitCharges(visitId) {
    return chargesSummaryFor(visitId);
  },

  async saveVisitCharges(visitId, lines) {
    const { error } = await supabase.rpc("save_visit_charges", {
      p_visit_id: visitId,
      p_lines: lines.map((l) => ({ id: l.id ?? null, lineType: l.lineType, description: l.description, amount: l.amount ?? null, testId: l.testId ?? null, customText: l.customText ?? null })),
    });
    if (error) return mapPostgresError(error);
    return chargesSummaryFor(visitId);
  },

  async finalizeCharges(visitId) {
    const { error } = await supabase.rpc("finalize_charges", { p_visit_id: visitId });
    if (error) return mapPostgresError(error);
    const [visitRes, chargesRes] = await Promise.all([supabase.from("visits").select("*").eq("id", visitId).maybeSingle(), chargesSummaryFor(visitId)]);
    if (!visitRes.data || !chargesRes.ok) return { ok: false, code: "UNKNOWN_ERROR", message: "Failed to load finalized charges." };
    return ok({ visit: await mapVisit(visitRes.data), charges: chargesRes.data });
  },

  async reopenCharges(visitId, reason) {
    const { error } = await supabase.rpc("reopen_charges", { p_visit_id: visitId, p_reason: reason });
    if (error) return mapPostgresError(error);
    const [visitRes, chargesRes] = await Promise.all([supabase.from("visits").select("*").eq("id", visitId).maybeSingle(), chargesSummaryFor(visitId)]);
    if (!visitRes.data || !chargesRes.ok) return { ok: false, code: "UNKNOWN_ERROR", message: "Failed to load reopened charges." };
    return ok({ visit: await mapVisit(visitRes.data), charges: chargesRes.data });
  },

  // -------------------------------------------------------------------
  // Pharmacy / inventory
  // -------------------------------------------------------------------
  async getPharmacyQueue() {
    const { data, error } = await supabase.from("pharmacy_visit_view").select("*").eq("status", "prescribed");
    if (error) return mapPostgresError(error);
    return ok(await Promise.all((data ?? []).map(mapVisit)));
  },

  async dispenseVisit(visitId, lines, addedLines = []) {
    // TODO (Step 7 follow-up, not yet applied to any real project): dispense_visit's
    // SQL body and bill_items.source column still need updating to accept/record
    // addedLines (pharmacy-added medicines not on the doctor's prescription) — see
    // the mock adapter's dispenseVisit for the authoritative business rules this
    // RPC must mirror once that SQL work happens.
    const { data, error } = await supabase.rpc("dispense_visit", {
      p_visit_id: visitId,
      p_lines: lines.map((l) => ({ visitMedicineId: l.visitMedicineId, quantity: l.quantity, isPack: l.isPack })),
      p_added_lines: addedLines.map((l) => ({ medicineId: l.medicineId, quantity: l.quantity, isPack: l.isPack })),
    });
    if (error) return mapPostgresError(error);
    const row = Array.isArray(data) ? data[0] : data;
    const [visitRes, billRes] = await Promise.all([
      supabase.from("visits").select("*").eq("id", visitId).maybeSingle(),
      supabase.from("bills").select("*").eq("id", row.bill_id).maybeSingle(),
    ]);
    if (!visitRes.data || !billRes.data) return { ok: false, code: "UNKNOWN_ERROR", message: "Failed to load dispensed visit." };
    const bill: Bill = {
      id: billRes.data.id,
      billNumber: Number(billRes.data.bill_number),
      visitId,
      consultationFee: Number(billRes.data.consultation_fee),
      medicineTotal: Number(billRes.data.medicine_total),
      grandTotal: Number(billRes.data.grand_total),
      createdAt: billRes.data.created_at,
    };
    const billItemsRes = await supabaseAdapter.getBillItems(bill.id);
    return ok({ visit: await mapVisit(visitRes.data), bill, billItems: billItemsRes.ok ? billItemsRes.data : [] });
  },

  async getBillItems(billId) {
    const { data, error } = await supabase.from("bill_items").select("*").eq("bill_id", billId);
    if (error) return mapPostgresError(error);
    return ok(
      (data ?? []).map((row) => ({
        id: row.id as string,
        billId: row.bill_id as string,
        medicineId: row.medicine_id as string,
        medicineName: (row.medicines as unknown as { name: string } | null)?.name ?? "",
        quantity: Number(row.quantity_base_units),
        isPack: false,
        pricePerUnit: Number(row.price_per_unit),
        lineTotal: Number(row.line_total),
        source: (row.source as BillItem["source"]) ?? "prescribed",
      })),
    );
  },

  async searchMedicines(query, pagination) {
    const { from, to, page, pageSize } = paginationRange(pagination);
    const q = query.trim();
    const { data, error, count } = await supabase
      .from("medicines")
      .select("*", { count: "exact" })
      .eq("is_active", true)
      .or(`name.ilike.%${q}%,code.ilike.%${q}%`)
      .range(from, to);
    if (error) return mapPostgresError(error);
    const items = (data ?? []).map(mapMedicine);
    return ok(toPaginated(items, count ?? items.length, page, pageSize));
  },

  async stockIn(medicineId, quantity, isPack, pricePerUnit) {
    const { error } = await supabase.rpc("stock_in", { p_medicine_id: medicineId, p_quantity: quantity, p_is_pack: isPack, p_price_per_unit: pricePerUnit });
    if (error) return mapPostgresError(error);
    const { data } = await supabase.from("medicines").select("*").eq("id", medicineId).maybeSingle();
    return ok(mapMedicine(data!));
  },

  async adjustStock(medicineId, deltaBaseUnits, reason) {
    const { error } = await supabase.rpc("adjust_stock", { p_medicine_id: medicineId, p_delta_base_units: deltaBaseUnits, p_reason: reason });
    if (error) return mapPostgresError(error);
    const { data } = await supabase.from("medicines").select("*").eq("id", medicineId).maybeSingle();
    return ok(mapMedicine(data!));
  },

  // -------------------------------------------------------------------
  // Lists
  // -------------------------------------------------------------------
  async getSymptoms() {
    const { data, error } = await supabase.from("symptoms").select("*").order("code");
    if (error) return mapPostgresError(error);
    return ok((data ?? []).map(mapListItem));
  },
  async getDiagnoses() {
    const { data, error } = await supabase.from("diagnoses").select("*").order("code");
    if (error) return mapPostgresError(error);
    return ok((data ?? []).map(mapListItem));
  },
  async getTests() {
    const { data, error } = await supabase.from("tests").select("*").order("code");
    if (error) return mapPostgresError(error);
    return ok((data ?? []).map(mapListItem));
  },
  async getMedicinesList(pagination) {
    const { from, to, page, pageSize } = paginationRange(pagination);
    const { data, error, count } = await supabase.from("medicines").select("*", { count: "exact" }).order("code").range(from, to);
    if (error) return mapPostgresError(error);
    const items = (data ?? []).map(mapMedicine);
    return ok(toPaginated(items, count ?? items.length, page, pageSize));
  },

  async createMedicine(input) {
    const { data, error } = await supabase.rpc("create_medicine", {
      p_name: input.name,
      p_company: input.company ?? null,
      p_units_per_pack: input.unitsPerPack,
      p_price_per_unit: input.pricePerUnit,
    });
    if (error) return mapPostgresError(error);
    const { data: row } = await supabase.from("medicines").select("*").eq("id", data).maybeSingle();
    return ok(mapMedicine(row!));
  },

  async addListItem(listType, name, pricePerTest) {
    const { data, error } = await supabase.rpc("add_list_item", { p_list_type: listType, p_name: name, p_price_per_test: pricePerTest ?? null });
    if (error) return mapPostgresError(error);
    const table = listType === "symptom" ? "symptoms" : listType === "diagnosis" ? "diagnoses" : "tests";
    const { data: row } = await supabase.from(table).select("*").eq("id", data).maybeSingle();
    return ok(mapListItem(row!));
  },

  async renameListItem(listType, id, name) {
    const { error } = await supabase.rpc("rename_list_item", { p_list_type: listType, p_id: id, p_name: name });
    if (error) return mapPostgresError(error);
    const table = listType === "symptom" ? "symptoms" : listType === "diagnosis" ? "diagnoses" : listType === "test" ? "tests" : "medicines";
    const { data: row } = await supabase.from(table).select("*").eq("id", id).maybeSingle();
    return ok(listType === "medicine" ? (mapMedicine(row!) as unknown as ListItem) : mapListItem(row!));
  },

  async updateTestPrice(id, pricePerTest) {
    const { error } = await supabase.rpc("update_test_price", { p_id: id, p_price_per_test: pricePerTest });
    if (error) return mapPostgresError(error);
    const { data: row } = await supabase.from("tests").select("*").eq("id", id).maybeSingle();
    return ok(mapListItem(row!));
  },

  async deactivateListItem(listType, id) {
    const { error } = await supabase.rpc("deactivate_list_item", { p_list_type: listType, p_id: id });
    if (error) return mapPostgresError(error);
    return ok(undefined);
  },

  // -------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------
  async getSettings() {
    const { data, error } = await supabase.from("app_settings").select("*").eq("id", 1).maybeSingle();
    if (error) return mapPostgresError(error);
    if (!data) return { ok: false, code: "NOT_FOUND", message: "Settings not found." };
    return ok({
      clinicName: data.clinic_name,
      clinicAddress: data.clinic_address,
      clinicPhone: data.clinic_phone,
      defaultConsultationFee: Number(data.default_consultation_fee),
      receiptFooter: data.receipt_footer,
    });
  },

  async updateSettings(input: Partial<AppSettings>) {
    const { error } = await supabase.rpc("update_settings", {
      p_clinic_name: input.clinicName ?? null,
      p_clinic_address: input.clinicAddress ?? null,
      p_clinic_phone: input.clinicPhone ?? null,
      p_default_consultation_fee: input.defaultConsultationFee ?? null,
      p_receipt_footer: input.receiptFooter ?? null,
    });
    if (error) return mapPostgresError(error);
    return this.getSettings();
  },

  // -------------------------------------------------------------------
  // Admin: users — route through server actions using the admin (service-role)
  // client, since RLS-respecting clients cannot manage auth.users. See
  // src/app/portal/admin/users/actions.ts (Step 7 server actions).
  // -------------------------------------------------------------------
  async getUsers(pagination) {
    const { from, to, page, pageSize } = paginationRange(pagination);
    const { data, error, count } = await supabase.from("profiles").select("*", { count: "exact" }).order("created_at").range(from, to);
    if (error) return mapPostgresError(error);
    return ok(toPaginated((data ?? []).map(mapProfile), count ?? 0, page, pageSize));
  },

  async getActiveDoctors() {
    const { data, error } = await supabase.from("profiles").select("id, full_name, designation").eq("role", "doctor").eq("is_active", true);
    if (error) return mapPostgresError(error);
    return ok((data ?? []).map((d) => ({ id: d.id as string, fullName: d.full_name as string, designation: (d.designation as string) ?? undefined })));
  },

  async createUser(input) {
    const res = await fetch("/api/admin/users", { method: "POST", body: JSON.stringify(input) });
    const json = await res.json();
    if (!res.ok) return json as Result<UserProfile>;
    return ok(json as UserProfile);
  },

  async deactivateUser(userId) {
    const res = await fetch(`/api/admin/users/${userId}/deactivate`, { method: "POST" });
    if (!res.ok) return (await res.json()) as Result<void>;
    return ok(undefined);
  },

  async reactivateUser(userId) {
    const res = await fetch(`/api/admin/users/${userId}/reactivate`, { method: "POST" });
    if (!res.ok) return (await res.json()) as Result<void>;
    return ok(undefined);
  },

  async resetUserPassword(userId, newPassword) {
    const res = await fetch(`/api/admin/users/${userId}/reset-password`, { method: "POST", body: JSON.stringify({ newPassword }) });
    if (!res.ok) return (await res.json()) as Result<void>;
    return ok(undefined);
  },

  async changeUserRole(userId, role) {
    const res = await fetch(`/api/admin/users/${userId}/role`, { method: "POST", body: JSON.stringify({ role }) });
    const json = await res.json();
    if (!res.ok) return json as Result<UserProfile>;
    return ok(json as UserProfile);
  },

  // -------------------------------------------------------------------
  // Admin: visits + audit
  // -------------------------------------------------------------------
  async getAllVisits(filters, pagination) {
    const { from, to, page, pageSize } = paginationRange(pagination);
    let builder = supabase.from("visits").select("*", { count: "exact" });
    if (filters.fromDate) builder = builder.gte("created_at", filters.fromDate);
    if (filters.toDate) builder = builder.lte("created_at", filters.toDate);
    const { data, error, count } = await builder.order("created_at", { ascending: false }).range(from, to);
    if (error) return mapPostgresError(error);
    const items = await Promise.all((data ?? []).map(mapVisit));
    return ok(toPaginated(items, count ?? items.length, page, pageSize));
  },

  async getAuditLog(filters, pagination) {
    const { from, to, page, pageSize } = paginationRange(pagination);
    let builder = supabase.from("audit_log").select("*, profiles(full_name)", { count: "exact" });
    if (filters.fromDate) builder = builder.gte("created_at", filters.fromDate);
    if (filters.toDate) builder = builder.lte("created_at", filters.toDate);
    if (filters.actorId) builder = builder.eq("actor_id", filters.actorId);
    const { data, error, count } = await builder.order("created_at", { ascending: false }).range(from, to);
    if (error) return mapPostgresError(error);
    const items: AuditLogRow[] = (data ?? []).map((r) => ({
      id: r.id,
      actorId: r.actor_id,
      actorName: (r.profiles as unknown as { full_name: string } | null)?.full_name ?? "—",
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      details: r.details,
      createdAt: r.created_at,
    }));
    return ok(toPaginated(items, count ?? items.length, page, pageSize));
  },

  // -------------------------------------------------------------------
  // Bills
  // -------------------------------------------------------------------
  async getBill(visitId) {
    const { data, error } = await supabase.from("bills").select("*").eq("visit_id", visitId).maybeSingle();
    if (error) return mapPostgresError(error);
    if (!data) return ok(null);
    const bill: Bill = {
      id: data.id,
      billNumber: Number(data.bill_number),
      visitId,
      consultationFee: Number(data.consultation_fee),
      medicineTotal: Number(data.medicine_total),
      grandTotal: Number(data.grand_total),
      createdAt: data.created_at,
    };
    return ok(bill);
  },
};
