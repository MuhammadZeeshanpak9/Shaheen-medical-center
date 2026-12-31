"use client";

import type {
  AppSettings,
  AuditLogRow,
  Bill,
  BillItem,
  ChargesSummary,
  DataContract,
  LedgerSummary,
  ListItem,
  Medicine,
  Paginated,
  PaginationParams,
  Patient,
  PatientHistoryVisit,
  DoctorSeenPatient,
  PharmacyPatientView,
  PharmacyVisitTestLine,
  ReceivableBalance,
  ReceivableEntryRow,
  ReceivableListRow,
  ChargesReceivableRow,
  Result,
  SalesReportRow,
  UserProfile,
  Visit,
  VisitChargeLine,
  VisitListItem,
  WalkinBill,
  WalkinBillLine,
  WalkinServiceCatalogItem,
  WhatsappReminder,
} from "@/lib/data/contract";
import { createClient } from "@/lib/supabase/client";
import { mapPostgresError, ok } from "./error-mapping";
import { karachiDateKey, karachiDayBounds } from "@/lib/datetime";
import { normalizePkPhone } from "@/lib/phone";
import { isTransientAuthError } from "@/lib/supabase/auth-error";

/**
 * Addendum 30: escapes a value for safe embedding inside a PostgREST `.or()`
 * filter string, whose own syntax uses `,` to separate conditions and `()`
 * for grouping — an unescaped value containing either breaks the filter
 * (or, worse, silently changes which rows it matches). Per PostgREST's own
 * documented escaping rule: wrap the value in double quotes, backslash-
 * escaping any internal `"` or `\`.
 */
function escapePostgrestOrValue(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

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
  return { id: row.id as string, patientCode: row.patient_code as string, fullName: row.full_name as string, phone: (row.phone as string) ?? "" };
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

/**
 * Addendum 23, Stage 1 (bug 2): pharmacy has no base-table SELECT on `patients`
 * at all since migration 0017 — its only read path is `pharmacy_patient_view`
 * (id, patient_code, full_name, and now phone per Amendment C). `mapVisit`
 * previously always queried `patients` directly regardless of caller role,
 * which RLS-filtered to zero rows for pharmacy and silently produced
 * "Unknown patient" / blank code on every pharmacy-rendered visit. The caller
 * must pass its own already-resolved role so this doesn't issue an extra
 * `getCurrentUser` round trip per visit.
 */
async function mapVisit(row: Record<string, unknown>, callerRole?: UserProfile["role"]): Promise<Visit> {
  const visitId = row.id as string;
  const patientId = row.patient_id as string;
  const isPharmacy = callerRole === "pharmacy";
  const patientTable = isPharmacy ? "pharmacy_patient_view" : "patients";
  const patientSelect = isPharmacy ? "full_name, patient_code, phone" : "full_name, patient_code";
  // Addendum 27: pharmacy has no base-table SELECT on `visit_tests` either
  // (migration 0017 dropped pharmacy's only policy on `visits`, and
  // `visit_tests` never got its own pharmacy-scoped policy). Querying it
  // directly for pharmacy would RLS-filter to zero rows silently. Pharmacy
  // must read prescribed tests via the `pharmacy_visit_tests` RPC instead
  // (see getPharmacyVisitTests) — `testIds` is left empty here for pharmacy.
  const [symptomsRes, diagnosesRes, testsRes, medicinesRes, patientRes] = await Promise.all([
    supabase.from("visit_symptoms").select("symptom_id").eq("visit_id", visitId),
    supabase.from("visit_diagnoses").select("diagnosis_id").eq("visit_id", visitId),
    isPharmacy
      ? Promise.resolve({ data: [] as Array<{ test_id: string }> })
      : supabase.from("visit_tests").select("test_id").eq("visit_id", visitId),
    supabase.from("visit_medicines").select("*, medicines(name)").eq("visit_id", visitId),
    supabase.from(patientTable).select(patientSelect).eq("id", patientId).maybeSingle(),
  ]);
  const patientRow = patientRes.data as { full_name: string; patient_code: string; phone?: string } | null;

  return {
    id: visitId,
    patientId,
    patientName: patientRow?.full_name ?? "Unknown patient",
    patientCode: patientRow?.patient_code ?? "",
    patientPhone: isPharmacy ? (patientRow?.phone ?? "") : undefined,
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

/**
 * Addendum 23, Stage 0c: a lightweight list mapper for LIST screens only
 * (Today's visits, Charges pending, admin visits) — these never feed a
 * detail/consultation form directly (see VisitListItem's doc comment and
 * Amendment H1), so unlike `mapVisit` they skip visit_symptoms/diagnoses/
 * tests/medicines entirely and resolve every row's patient with ONE batched
 * `in (...)` query instead of one query per visit. Without this, a 100-visit
 * list issued ~500 requests per poll (5 per visit via `mapVisit`); this issues
 * a small constant number regardless of list size. The doctor/pharmacy queues
 * deliberately keep using the full per-visit `mapVisit` (see getDoctorQueue/
 * getPharmacyQueue below) because their selected item is fed straight into
 * ConsultationForm/DispenseForm, which seed their editable state from it.
 */
async function mapVisitListItems(rows: Record<string, unknown>[], isPharmacy: boolean): Promise<VisitListItem[]> {
  if (rows.length === 0) return [];
  const patientIds = Array.from(new Set(rows.map((r) => r.patient_id as string)));
  const patientTable = isPharmacy ? "pharmacy_patient_view" : "patients";
  const { data: patientRows } = await supabase.from(patientTable).select("id, full_name, patient_code").in("id", patientIds);
  const patientById = new Map((patientRows ?? []).map((p) => [p.id as string, p as { full_name: string; patient_code: string }]));
  return rows.map((row) => {
    const patientRow = patientById.get(row.patient_id as string);
    return {
      id: row.id as string,
      patientId: row.patient_id as string,
      patientName: patientRow?.full_name ?? "Unknown patient",
      patientCode: patientRow?.patient_code ?? "",
      doctorId: (row.doctor_id as string) ?? null,
      createdBy: row.created_by as string,
      status: row.status as Visit["status"],
      consultationFee: row.consultation_fee === undefined ? 0 : Number(row.consultation_fee),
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
  });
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

function mapWalkinService(row: Record<string, unknown>): WalkinServiceCatalogItem {
  return {
    id: row.id as string,
    name: row.name as string,
    defaultPrice: Number(row.default_price),
    isActive: row.is_active as boolean,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/** Fills in amountReceived/pending for a walk-in bill by reading its ledger
 * balance (Addendum 17, Part A) — these aren't columns on `bills`, only
 * derivable from `receivable_entries` via get_balance, so every read path
 * (create, get, list, void) must call this, not just the create path. */
async function withWalkinBalance(bill: WalkinBill): Promise<WalkinBill> {
  if (!bill.customerPhone) return bill;
  const { data: balanceRows } = await supabase.rpc("get_balance", { p_patient_id: null, p_customer_phone: bill.customerPhone });
  const walkinBalance = (balanceRows ?? []).find((r: { scope: string }) => r.scope === "walkin");
  const pending = walkinBalance ? Number(walkinBalance.balance) : 0;
  return { ...bill, amountReceived: bill.grandTotal - pending, pending };
}

function mapWalkinBill(row: Record<string, unknown>): WalkinBill {
  return {
    id: row.id as string,
    walkinBillCode: row.walkin_bill_code as string,
    customerName: row.customer_name as string,
    customerPhone: (row.customer_phone as string) ?? undefined,
    customerPhoneDisplay: (row.customer_phone_display as string) ?? undefined,
    discountPercent: Number(row.walkin_discount_percent ?? 0),
    discountAmount: Number(row.walkin_discount_amount ?? 0),
    subtotal: Number(row.walkin_subtotal ?? 0),
    grandTotal: Number(row.grand_total ?? row.walkin_total ?? 0),
    status: row.status as WalkinBill["status"],
    createdAt: row.created_at as string,
    voidedAt: (row.voided_at as string) ?? undefined,
    voidReason: (row.void_reason as string) ?? undefined,
  };
}

function mapWalkinBillItem(row: Record<string, unknown>): WalkinBillLine {
  return {
    id: row.id as string,
    kind: row.kind as WalkinBillLine["kind"],
    medicineId: (row.medicine_id as string) ?? null,
    testId: (row.test_id as string) ?? null,
    serviceId: (row.service_id as string) ?? null,
    lineName: row.line_name as string,
    quantity: Number(row.quantity_base_units),
    unitPrice: Number(row.price_per_unit),
    lineTotal: Number(row.line_total),
  };
}

/** Who created a walk-in bill — read from the walkin_bill_created audit row, same as the mock adapter (no dedicated served_by column). */
async function servedByUsernameFor(billId: string): Promise<string | undefined> {
  const { data } = await supabase
    .from("audit_log")
    .select("actor_id, profiles(username)")
    .eq("action", "walkin_bill_created")
    .eq("entity_id", billId)
    .maybeSingle();
  if (!data) return undefined;
  return (data.profiles as unknown as { username: string } | null)?.username;
}

async function withServedBy(bill: WalkinBill): Promise<WalkinBill> {
  return { ...bill, servedByUsername: await servedByUsernameFor(bill.id) };
}

async function chargesSummaryFor(visitId: string): Promise<Result<ChargesSummary>> {
  const { data: lines, error } = await supabase.from("visit_charges").select("*").eq("visit_id", visitId).order("sort_order");
  if (error) return mapPostgresError(error);
  const { data: visitRow } = await supabase.from("visits").select("charges_finalized_at").eq("id", visitId).maybeSingle();
  const mapped = (lines ?? []).map(mapChargeLine);
  // Addendum 27: names only, no prices — reception can already read
  // visit_tests/tests through its existing visit access (no RLS change
  // needed for this read, unlike pharmacy's). Dedup against any legacy
  // 'test' visit_charges lines by testId, so a pre-Addendum-27 finalized
  // visit never double-lists the same test.
  const { data: visitTestRows } = await supabase.from("visit_tests").select("test_id, tests(name)").eq("visit_id", visitId);
  const legacyTestIds = new Set(mapped.filter((l) => l.lineType === "test" && l.testId).map((l) => l.testId!));
  const prescribedTestNames = (visitTestRows ?? [])
    .filter((row) => !legacyTestIds.has(row.test_id as string))
    .map((row) => (row.tests as unknown as { name: string } | null)?.name)
    .filter((n): n is string => !!n);
  return ok({
    visitId,
    lines: mapped,
    total: Math.round(mapped.reduce((sum, l) => sum + (l.amount ?? 0), 0) * 100) / 100,
    finalized: !!visitRow?.charges_finalized_at,
    prescribedTestNames,
  });
}

export const supabaseAdapter: DataContract = {
  // -------------------------------------------------------------------
  // Auth
  // -------------------------------------------------------------------
  async getCurrentUser() {
    // Addendum 32: supabase.auth.getUser() with no session resolves with
    // user: null AND an AuthSessionMissingError — that's the real "signed
    // out" case and must still return ok(null). A TRANSIENT failure
    // (network/5xx, or a thrown exception) must NOT collapse into ok(null)
    // — that used to make PortalShell/layout.tsx indistinguishable from a
    // real sign-out on a plain network blip, redirecting every brand-new
    // tab (e.g. every print tab) to /login on the first such blip.
    let userRes;
    try {
      const res = await supabase.auth.getUser();
      if (res.error && isTransientAuthError(res.error)) return mapPostgresError(res.error);
      userRes = res.data;
    } catch (err) {
      return mapPostgresError(err as { message: string });
    }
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
    } else if (isPharmacy) {
      builder = builder.ilike("full_name", `%${q}%`);
    } else {
      // Addendum 30: always match the name. Only ALSO try a phone match
      // when the query normalizes as a phone number or has 3+ digits —
      // never for a purely alphabetic query, which would otherwise build
      // an empty/near-empty phone.ilike pattern matching every row.
      const digits = q.replace(/\D/g, "");
      const normalized = normalizePkPhone(q);
      const nameClause = `full_name.ilike.${escapePostgrestOrValue(`%${q}%`)}`;
      if (normalized) {
        builder = builder.or(`${nameClause},phone.eq.${normalized}`);
      } else if (digits.length >= 3) {
        builder = builder.or(`${nameClause},phone.ilike.${escapePostgrestOrValue(`%${digits}%`)}`);
      } else {
        builder = builder.ilike("full_name", `%${q}%`);
      }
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
    // Addendum 12, C1: routed through update_patient (SECURITY DEFINER) —
    // there is no longer a direct UPDATE policy on patients for any role.
    const { error } = await supabase.rpc("update_patient", {
      p_patient_id: id,
      p_full_name: input.fullName ?? null,
      p_phone: input.phone ?? null,
      p_phone_display: input.phoneDisplay ?? input.phone ?? null,
      p_age: input.age ?? null,
      p_gender: input.gender ?? null,
      p_address: input.address ?? null,
    });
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
    const items = await Promise.all((data ?? []).map((row) => mapVisit(row)));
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
    return ok(await mapVisit(data, current?.role));
  },

  async getTodayVisits(pagination) {
    // Addendum 23, 1.2c/G6: must return visits created today (Asia/Karachi
    // boundary, not the server's local timezone) PLUS every visit that's
    // still open (waiting/in_consultation/prescribed) regardless of when it
    // was created — a visit opened yesterday but still prescribed-with-
    // charges-finalized must stay visible to reception, not just
    // disappear at midnight. Only dispensed/cancelled visits from earlier
    // days are excluded. Supabase's query builder has no native OR-across-
    // AND-groups with .or() combining a column range and an `in` list
    // cleanly for this shape, so two queries are issued and merged client-side,
    // de-duplicated by id (a visit can satisfy both clauses).
    const { from, to, page, pageSize } = paginationRange(pagination);
    const { startUtc } = karachiDayBounds();
    const [todayRes, openRes] = await Promise.all([
      supabase.from("visits").select("*").gte("created_at", startUtc.toISOString()),
      supabase.from("visits").select("*").in("status", ["waiting", "in_consultation", "prescribed"]),
    ]);
    if (todayRes.error) return mapPostgresError(todayRes.error);
    if (openRes.error) return mapPostgresError(openRes.error);
    const byId = new Map<string, Record<string, unknown>>();
    for (const row of [...(todayRes.data ?? []), ...(openRes.data ?? [])]) byId.set(row.id as string, row);
    const allRows = Array.from(byId.values()).sort((a, b) => (b.created_at as string).localeCompare(a.created_at as string));
    const total = allRows.length;
    const pageRows = allRows.slice(from, to + 1);
    const current = await currentUser();
    const items = await mapVisitListItems(pageRows, current?.role === "pharmacy");
    return ok(toPaginated(items, total, page, pageSize));
  },

  async getDoctorQueue(doctorId) {
    const { data, error } = await supabase.from("visits").select("*").eq("doctor_id", doctorId).in("status", ["waiting", "in_consultation"]);
    if (error) return mapPostgresError(error);
    return ok(await Promise.all((data ?? []).map((row) => mapVisit(row))));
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
      // Addendum 12, C1: routed through autosave_visit_vitals (SECURITY
      // DEFINER) — visits no longer has any direct UPDATE policy/privilege.
      const { error } = await supabase.rpc("autosave_visit_vitals", { p_visit_id: visitId, p_vitals: partial.vitals });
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
    const items = await mapVisitListItems(data ?? [], false); // reception/admin only — never pharmacy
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

  async finalizeCharges(visitId, amountReceived) {
    const { error } = await supabase.rpc("finalize_charges", { p_visit_id: visitId, p_amount_received: amountReceived ?? null });
    if (error) return mapPostgresError(error);
    const [visitRes, chargesRes] = await Promise.all([supabase.from("visits").select("*").eq("id", visitId).maybeSingle(), chargesSummaryFor(visitId)]);
    if (!visitRes.data || !chargesRes.ok) return { ok: false, code: "UNKNOWN_ERROR", message: "Failed to load finalized charges." };
    const charges = chargesRes.data;
    // Addendum 17, A2a: surface the pending amount on the returned summary by
    // reading it back from the ledger (get_balance), since ChargesSummary has
    // no own storage for it — receivable_entries has no base-table grant, so
    // this RPC is the only read path (Part A3).
    const { data: balanceRows } = await supabase.rpc("get_balance", { p_patient_id: visitRes.data.patient_id, p_customer_phone: null });
    const chargesBalance = (balanceRows ?? []).find((r: { scope: string }) => r.scope === "charges");
    const pending = chargesBalance ? Number(chargesBalance.balance) : 0;
    return ok({ visit: await mapVisit(visitRes.data), charges: { ...charges, amountReceived: charges.total - pending, pending } });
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
    return ok(await Promise.all((data ?? []).map((row) => mapVisit(row, "pharmacy"))));
  },

  async dispenseVisit(visitId, lines, addedLines = [], discountPercent = 0, amountReceived, testLines = []) {
    const { data, error } = await supabase.rpc("dispense_visit", {
      p_visit_id: visitId,
      p_lines: lines.map((l) => ({
        visitMedicineId: l.visitMedicineId,
        quantity: l.quantity,
        isPack: l.isPack,
        ...(l.unitPrice !== undefined ? { unitPrice: l.unitPrice } : {}),
        ...(l.price !== undefined ? { price: l.price } : {}),
      })),
      p_added_lines: addedLines.map((l) => ({
        medicineId: l.medicineId,
        quantity: l.quantity,
        isPack: l.isPack,
        ...(l.unitPrice !== undefined ? { unitPrice: l.unitPrice } : {}),
      })),
      p_discount_percent: discountPercent,
      p_amount_received: amountReceived ?? null,
      p_test_lines: testLines.map((l) => ({
        testId: l.testId,
        ...(l.unitPrice !== undefined ? { unitPrice: l.unitPrice } : {}),
        ...(l.added !== undefined ? { added: l.added } : {}),
      })),
    });
    if (error) return mapPostgresError(error);
    const row = Array.isArray(data) ? data[0] : data;
    // Addendum 23, Stage 1 (bug 3): the RPC above is the real transactional
    // boundary — by the time it returns `ok`, stock is decremented, the bill
    // is created, and the visit is `dispensed`. Pharmacy has no base-table
    // SELECT on `visits`/`bills` at all (only `pharmacy_visit_view`/
    // `pharmacy_bill_view`, and `bills_select` excludes pharmacy for
    // bill_type='visit' rows) — reading the base tables directly here always
    // returned null under RLS and reported a successful, committed dispense
    // as "Failed to load dispensed visit." Every read below is therefore
    // enrichment-only: if ANY of it fails, we still return `ok` using the
    // RPC's own returned bill_id/totals, never an error for a dispense that
    // has already durably succeeded.
    const [visitRes, billRes] = await Promise.all([
      supabase.from("pharmacy_visit_view").select("*").eq("id", visitId).maybeSingle(),
      supabase.from("pharmacy_bill_view").select("*").eq("id", row.bill_id).maybeSingle(),
    ]);
    const bill: Bill = {
      id: row.bill_id,
      billNumber: Number(row.bill_number),
      visitId,
      consultationFee: 0,
      medicineSubtotal: billRes.data ? Number(billRes.data.medicine_subtotal) : Number(row.medicine_total),
      discountPercent: billRes.data ? Number(billRes.data.discount_percent) : discountPercent,
      discountAmount: billRes.data ? Number(billRes.data.discount_amount) : 0,
      medicineTotal: Number(row.medicine_total),
      grandTotal: Number(row.grand_total),
      createdAt: billRes.data ? (billRes.data.created_at as string) : new Date().toISOString(),
    };
    // Addendum 22, item 5: derive amountReceived/pending from THIS visit's
    // own ledger rows (get_visit_ledger_summary), not the patient's overall
    // medicine balance (get_balance) — a patient with an older visit's own
    // separate pending amount would otherwise bleed into this visit's
    // figures. dispenseVisit is pharmacy-only, so this call is always
    // allowed. These fields describe billing-time state, not necessarily
    // the patient's current live balance — see Bill.pending's doc comment.
    // This read, too, is enrichment-only: a failure here must not turn an
    // already-successful dispense into a reported error.
    const { data: ledgerRows } = await supabase.rpc("get_visit_ledger_summary", { p_visit_id: visitId, p_scope: "medicine" });
    const ledgerRow = Array.isArray(ledgerRows) ? ledgerRows[0] : ledgerRows;
    if (ledgerRow) {
      bill.pending = Number(ledgerRow.pending);
      bill.amountReceived = Number(ledgerRow.total_paid);
    }
    const billItemsRes = await supabaseAdapter.getBillItems(bill.id);
    // Degraded fallback (per the comment above): the dispense already
    // committed even if this enrichment read failed, so a minimal stand-in
    // visit — built from nothing but the id the caller already gave us — is
    // returned rather than failing the whole call. The UI only needs this to
    // confirm the dispense succeeded; a fresh getVisit/getPharmacyQueue call
    // will pick up the real patient/status fields moments later.
    const visit: Visit = visitRes.data
      ? await mapVisit(visitRes.data, "pharmacy")
      : {
          id: visitId,
          patientId: "",
          patientName: "",
          patientCode: "",
          doctorId: null,
          createdBy: "",
          status: "dispensed",
          consultationFee: 0,
          symptomIds: [],
          diagnosisIds: [],
          testIds: [],
          medicines: [],
          createdAt: new Date().toISOString(),
        };
    return ok({ visit, bill, billItems: billItemsRes.ok ? billItemsRes.data : [] });
  },

  async getBillItems(billId) {
    const { data, error } = await supabase.from("bill_items").select("*").eq("bill_id", billId);
    if (error) return mapPostgresError(error);
    return ok(
      (data ?? []).map((row) => ({
        id: row.id as string,
        billId: row.bill_id as string,
        medicineId: (row.medicine_id as string | null) ?? null,
        // Addendum 23, Phase 2, Stage 5.3 / Addendum 27: `line_name` is the
        // only name a 'service' or 'test' row has — medicine_id/the
        // medicines join are both null for either. `(row.medicines as
        // unknown as { name: string } | null)?.name` was never populated by
        // this plain `select("*")` to begin with (no explicit embed syntax)
        // — line_name is a real column and the reliable source either way.
        medicineName: (row.line_name as string) ?? "",
        quantity: Number(row.quantity_base_units),
        isPack: false,
        pricePerUnit: Number(row.price_per_unit),
        lineTotal: Number(row.line_total),
        source: (row.source as BillItem["source"]) ?? "prescribed",
        kind: (row.kind as BillItem["kind"]) ?? "stock",
        lineName: (row.line_name as string) ?? "",
        displayName: (row.line_name as string) ?? "",
      })),
    );
  },

  async getPharmacyVisitTests(visitId) {
    // Addendum 27: RPC only — pharmacy has no base-table SELECT on
    // visit_tests/visits at all (see pharmacy_visit_tests's own migration
    // comment). A direct .from("visit_tests") read here would silently
    // return zero rows, not an error — never do that.
    const { data, error } = await supabase.rpc("pharmacy_visit_tests", { p_visit_id: visitId });
    if (error) return mapPostgresError(error);
    return ok(
      (data ?? []).map((row: { test_id: string; test_name: string; list_price: number | null }) => ({
        testId: row.test_id,
        testName: row.test_name,
        listPrice: row.list_price === null ? null : Number(row.list_price),
      })) as PharmacyVisitTestLine[],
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
  async getTestsForOrdering() {
    // Addendum 27: explicit columns only — price_per_test is never
    // requested, so it never appears in the network response for the
    // doctor/reception callers that use this instead of getTests().
    const { data, error } = await supabase.from("tests").select("id, code, name, is_active").order("code");
    if (error) return mapPostgresError(error);
    return ok((data ?? []).map((row) => ({ id: row.id as string, code: row.code as string, name: row.name as string, isActive: row.is_active as boolean })));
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

  async updateMedicinePackSizes(rows) {
    const { data, error } = await supabase.rpc("update_medicine_pack_sizes", {
      p_rows: rows.map((r) => ({ code: r.code, unitsPerPack: r.unitsPerPack ?? null, pricePerUnit: r.pricePerUnit ?? null })),
    });
    if (error) return mapPostgresError(error);
    const resultRows = (data ?? []) as Array<{ updated_code: string | null; updated_name: string | null; rejected_code: string | null; rejected_reason: string | null }>;
    const updated = resultRows.filter((r) => r.updated_code !== null).map((r) => ({ code: r.updated_code!, name: r.updated_name! }));
    const rejected = resultRows.filter((r) => r.rejected_code !== null).map((r) => ({ code: r.rejected_code!, reason: r.rejected_reason! }));
    return ok({ updated, rejected });
  },

  async importTests(rows) {
    const { data, error } = await supabase.rpc("import_tests", {
      p_rows: rows.map((r) => ({ name: r.name, code: r.code ?? null, pricePerTest: r.pricePerTest ?? null })),
    });
    if (error) return mapPostgresError(error);
    const resultRows = (data ?? []) as Array<{
      outcome: "inserted" | "price_changed" | "unchanged";
      test_code: string;
      test_name: string;
      old_price: number | null;
      new_price: number | null;
    }>;
    return ok(
      resultRows.map((r) => ({
        outcome: r.outcome,
        code: r.test_code,
        name: r.test_name,
        oldPrice: r.old_price !== null ? Number(r.old_price) : null,
        newPrice: r.new_price !== null ? Number(r.new_price) : null,
      })),
    );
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
      whatsappRemindersEnabled: data.whatsapp_reminders_enabled ?? false,
      maxDiscountPercent: Number(data.max_discount_percent ?? 100),
      walkinBillDefaultPrintFormat: (data.walkin_bill_default_print_format as AppSettings["walkinBillDefaultPrintFormat"]) ?? "thermal",
      printLetterheadOnA4: data.print_letterhead_on_a4 ?? true,
    });
  },

  async updateSettings(input: Partial<AppSettings>) {
    const { error } = await supabase.rpc("update_settings", {
      p_clinic_name: input.clinicName ?? null,
      p_clinic_address: input.clinicAddress ?? null,
      p_clinic_phone: input.clinicPhone ?? null,
      p_default_consultation_fee: input.defaultConsultationFee ?? null,
      p_receipt_footer: input.receiptFooter ?? null,
      p_whatsapp_reminders_enabled: input.whatsappRemindersEnabled ?? null,
      p_max_discount_percent: input.maxDiscountPercent ?? null,
      p_walkin_bill_default_print_format: input.walkinBillDefaultPrintFormat ?? null,
      p_print_letterhead_on_a4: input.printLetterheadOnA4 ?? null,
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
    // Addendum 23, Stage 1.1: was a direct `profiles` query, which
    // profiles_select_own_or_admin (0011) RLS-filters down to nothing for a
    // receptionist/doctor caller (own-row-or-admin only) — silently returned
    // an empty list, breaking the doctor-selection dropdown. list_doctors()
    // is a SECURITY DEFINER RPC that's explicitly allowed for
    // admin/receptionist/doctor.
    const { data, error } = await supabase.rpc("list_doctors", { p_include_inactive: false });
    if (error) return mapPostgresError(error);
    return ok((data ?? []).map((d: Record<string, unknown>) => ({ id: d.id as string, fullName: d.full_name as string, designation: (d.designation as string) ?? undefined })));
  },

  async getAllDoctors() {
    // Addendum 23, Stage 1.1/Amendment G5: used wherever a doctor's name is
    // displayed for an EXISTING visit (reassign-dropdown stays on
    // getActiveDoctors instead), so a since-deactivated doctor still
    // resolves to a name instead of "-" — unlike getActiveDoctors, this
    // includes inactive doctors.
    const { data, error } = await supabase.rpc("list_doctors", { p_include_inactive: true });
    if (error) return mapPostgresError(error);
    return ok(
      (data ?? []).map((d: Record<string, unknown>) => ({
        id: d.id as string,
        fullName: d.full_name as string,
        designation: (d.designation as string) ?? undefined,
        isActive: d.is_active as boolean,
      })),
    );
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
    const items = await mapVisitListItems(data ?? [], false); // admin only — never pharmacy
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

  async listAuditLogReadable(filters = {}, limit) {
    const { data, error } = await supabase.rpc("list_audit_log_readable", {
      p_from: filters.fromDate ?? null,
      p_to: filters.toDate ?? null,
      p_actor: filters.actorId ?? null,
      p_action: filters.action ?? null,
      p_limit: limit ?? 200,
    });
    if (error) return mapPostgresError(error);
    const rows = (data ?? []) as Array<{
      id: string;
      created_at: string;
      actor_id: string;
      actor_name: string;
      action: string;
      entity_type: string;
      entity_id: string;
      entity_description: string;
      details: unknown;
    }>;
    return ok(
      rows.map((r) => ({
        id: r.id,
        actorId: r.actor_id,
        actorName: r.actor_name,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        entityDescription: r.entity_description,
        details: r.details,
        createdAt: r.created_at,
      })),
    );
  },

  // -------------------------------------------------------------------
  // Bills
  // -------------------------------------------------------------------
  async getBill(visitId) {
    const current = await currentUser();
    const isPharmacy = current?.role === "pharmacy";
    // Addendum 12, C2: pharmacy reads bills only through pharmacy_bill_view
    // (no consultation_fee/grand_total — those columns simply aren't selected
    // by the view at all, so there's nothing to zero out here; they're
    // genuinely absent from what pharmacy can see, not just hidden client-side).
    const table = isPharmacy ? "pharmacy_bill_view" : "bills";
    const { data, error } = await supabase.from(table).select("*").eq("visit_id", visitId).maybeSingle();
    if (error) return mapPostgresError(error);
    if (!data) return ok(null);
    let amountReceived: number | undefined;
    let pending: number | undefined;
    // Addendum 22, item 5: get_visit_ledger_summary(..., 'medicine') is only
    // grantable to pharmacy/admin (0029) — never call it for reception/any
    // other role, or the whole getBill call would fail with FORBIDDEN for a
    // role that's otherwise allowed to read bills. Reception simply doesn't
    // get amountReceived/pending on this path (left undefined, not an
    // error). Also fixes the Addendum 17 bug where this was derived from
    // get_balance's patient-WIDE medicine balance — wrong whenever the
    // patient has an older visit's own separate pending amount.
    if (current && (current.role === "pharmacy" || current.role === "admin")) {
      const { data: ledgerRows } = await supabase.rpc("get_visit_ledger_summary", { p_visit_id: visitId, p_scope: "medicine" });
      const ledgerRow = Array.isArray(ledgerRows) ? ledgerRows[0] : ledgerRows;
      if (ledgerRow) {
        pending = Number(ledgerRow.pending);
        amountReceived = Number(ledgerRow.total_paid);
      }
    }
    const bill: Bill = {
      id: data.id,
      billNumber: Number(data.bill_number),
      visitId,
      consultationFee: isPharmacy ? 0 : Number(data.consultation_fee),
      medicineSubtotal: Number(data.medicine_subtotal),
      discountPercent: Number(data.discount_percent),
      discountAmount: Number(data.discount_amount),
      medicineTotal: Number(data.medicine_total),
      grandTotal: isPharmacy ? Number(data.medicine_total) : Number(data.grand_total),
      createdAt: data.created_at,
      amountReceived,
      pending,
    };
    return ok(bill);
  },

  // -------------------------------------------------------------------
  // Admin: sales report
  // -------------------------------------------------------------------
  // TODO(Step 7): replace this client-side aggregation with a SQL RPC (e.g. a
  // get_sales_report function doing the GROUP BY server-side) once the real
  // schema exists — this mirrors the mock adapter's logic exactly for now so
  // behavior is identical, but won't scale to a large bills table.
  async getSalesReport(filters) {
    const { fromDate, toDate, groupBy } = filters;
    const { data: visitsData, error: visitsError } = await supabase
      .from("visits")
      .select("id, dispensed_at")
      .eq("status", "dispensed")
      .gte("dispensed_at", fromDate)
      .lte("dispensed_at", toDate);
    if (visitsError) return mapPostgresError(visitsError);

    const visitIds = (visitsData ?? []).map((v) => v.id as string);

    const walkinRes = await supabase
      .from("bills")
      .select("created_at, grand_total")
      .eq("bill_type", "walkin")
      .eq("status", "active")
      .gte("created_at", fromDate)
      .lte("created_at", toDate);
    if (walkinRes.error) return mapPostgresError(walkinRes.error);

    if (visitIds.length === 0 && (walkinRes.data ?? []).length === 0) {
      return ok({ groupBy, rows: [], totals: { visitCount: 0, receptionTotal: 0, medicineTotal: 0, medicinesTotal: 0, testsTotal: 0, grandTotal: 0, walkinTotal: 0 } });
    }

    const [chargesRes, billsRes] = await Promise.all([
      supabase.from("visit_charges").select("visit_id, amount").in("visit_id", visitIds.length > 0 ? visitIds : [""]),
      supabase.from("bills").select("id, visit_id, medicine_total").eq("bill_type", "visit").in("visit_id", visitIds.length > 0 ? visitIds : [""]),
    ]);
    if (chargesRes.error) return mapPostgresError(chargesRes.error);
    if (billsRes.error) return mapPostgresError(billsRes.error);

    // Addendum 27: split medicine_total by bill_items.kind, scoped STRICTLY
    // to these visit bills' own ids (never an unscoped bill_items read
    // across every bill, which would silently pull a walk-in bill's own
    // kind='test' rows into this visit-bills testsTotal figure).
    const visitBillIds = (billsRes.data ?? []).map((b) => b.id as string);
    const billItemsRes =
      visitBillIds.length > 0 ? await supabase.from("bill_items").select("bill_id, kind, line_total").in("bill_id", visitBillIds) : { data: [], error: null };
    if (billItemsRes.error) return mapPostgresError(billItemsRes.error);
    const testsTotalByBillId = new Map<string, number>();
    for (const row of billItemsRes.data ?? []) {
      if (row.kind !== "test") continue;
      const billId = row.bill_id as string;
      testsTotalByBillId.set(billId, (testsTotalByBillId.get(billId) ?? 0) + Number(row.line_total ?? 0));
    }

    const receptionByVisit = new Map<string, number>();
    for (const row of chargesRes.data ?? []) {
      const visitId = row.visit_id as string;
      receptionByVisit.set(visitId, (receptionByVisit.get(visitId) ?? 0) + Number(row.amount ?? 0));
    }
    const medicineByVisit = new Map<string, number>();
    const testsByVisit = new Map<string, number>();
    for (const row of billsRes.data ?? []) {
      const visitId = row.visit_id as string;
      medicineByVisit.set(visitId, Number(row.medicine_total ?? 0));
      testsByVisit.set(visitId, testsTotalByBillId.get(row.id as string) ?? 0);
    }

    const buckets = new Map<string, SalesReportRow>();
    for (const v of visitsData ?? []) {
      const dispensedAt = new Date(v.dispensed_at as string);
      const { key, label } = salesPeriodFor(dispensedAt, groupBy);
      const receptionTotal = receptionByVisit.get(v.id as string) ?? 0;
      const medicineTotal = medicineByVisit.get(v.id as string) ?? 0;
      const testsTotal = testsByVisit.get(v.id as string) ?? 0;
      const medicinesTotal = medicineTotal - testsTotal;
      const row = buckets.get(key) ?? { periodStart: key, periodLabel: label, visitCount: 0, receptionTotal: 0, medicineTotal: 0, medicinesTotal: 0, testsTotal: 0, grandTotal: 0, walkinTotal: 0 };
      row.visitCount += 1;
      row.receptionTotal += receptionTotal;
      row.medicineTotal += medicineTotal;
      row.medicinesTotal += medicinesTotal;
      row.testsTotal += testsTotal;
      row.grandTotal = row.receptionTotal + row.medicineTotal;
      buckets.set(key, row);
    }

    // Walk-in revenue is bucketed and totalled SEPARATELY from visit revenue
    // (Addendum 11) — never folded into grandTotal above, which stays visit-only.
    for (const wb of walkinRes.data ?? []) {
      const { key, label } = salesPeriodFor(new Date(wb.created_at as string), groupBy);
      const row = buckets.get(key) ?? { periodStart: key, periodLabel: label, visitCount: 0, receptionTotal: 0, medicineTotal: 0, medicinesTotal: 0, testsTotal: 0, grandTotal: 0, walkinTotal: 0 };
      row.walkinTotal += Number(wb.grand_total ?? 0);
      buckets.set(key, row);
    }

    const rows = Array.from(buckets.values()).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
    const totals = rows.reduce(
      (acc, r) => ({
        visitCount: acc.visitCount + r.visitCount,
        receptionTotal: acc.receptionTotal + r.receptionTotal,
        medicineTotal: acc.medicineTotal + r.medicineTotal,
        medicinesTotal: acc.medicinesTotal + r.medicinesTotal,
        testsTotal: acc.testsTotal + r.testsTotal,
        grandTotal: acc.grandTotal + r.grandTotal,
        walkinTotal: acc.walkinTotal + r.walkinTotal,
      }),
      { visitCount: 0, receptionTotal: 0, medicineTotal: 0, medicinesTotal: 0, testsTotal: 0, grandTotal: 0, walkinTotal: 0 },
    );

    return ok({ groupBy, rows, totals });
  },

  async getWhatsappReminders(filters, pagination) {
    const page = pagination?.page ?? 1;
    const pageSize = pagination?.pageSize ?? 50;
    let query = supabase
      .from("whatsapp_reminders")
      .select("*", { count: "exact" })
      .order("scheduled_for", { ascending: false })
      .range((page - 1) * pageSize, page * pageSize - 1);
    if (filters.fromDate) query = query.gte("scheduled_for", filters.fromDate);
    if (filters.toDate) query = query.lte("scheduled_for", filters.toDate);
    const { data, error, count } = await query;
    if (error) return mapPostgresError(error);
    const items: WhatsappReminder[] = (data ?? []).map((row) => ({
      id: row.id as string,
      visitId: row.visit_id as string,
      patientId: row.patient_id as string,
      kind: row.kind as WhatsappReminder["kind"],
      status: row.status as WhatsappReminder["status"],
      scheduledFor: row.scheduled_for as string,
      claimedAt: (row.claimed_at as string | null) ?? undefined,
      sentAt: (row.sent_at as string | null) ?? undefined,
      errorMessage: (row.error_message as string | null) ?? undefined,
      twilioMessageSid: (row.twilio_message_sid as string | null) ?? undefined,
    }));
    return ok(toPaginated(items, count ?? items.length, page, pageSize));
  },

  // -------------------------------------------------------------------
  // Walk-in bills (Addendum 11) — pharmacy/admin only, independent of any visit/patient.
  // -------------------------------------------------------------------
  async createWalkinBill(input) {
    const { data, error } = await supabase.rpc("create_walkin_bill", {
      p_customer_name: input.customerName,
      p_customer_phone: input.customerPhone ?? null,
      p_discount_percent: input.discountPercent,
      p_idempotency_key: input.idempotencyKey,
      p_lines: input.lines,
      p_amount_received: input.amountReceived ?? null,
    });
    if (error) return mapPostgresError(error);
    const row = Array.isArray(data) ? data[0] : data;
    const { data: billRow, error: readError } = await supabase.from("bills").select("*").eq("id", row.bill_id).maybeSingle();
    if (readError || !billRow) return { ok: false, code: "UNKNOWN_ERROR", message: "Failed to load created walk-in bill." };
    const { data: itemRows, error: itemsError } = await supabase.from("bill_items").select("*").eq("bill_id", row.bill_id);
    if (itemsError) return mapPostgresError(itemsError);
    const bill = await withWalkinBalance(await withServedBy(mapWalkinBill(billRow)));
    return ok({ bill, items: (itemRows ?? []).map(mapWalkinBillItem) });
  },

  async listWalkinBills(filters, pagination) {
    const { from, to, page, pageSize } = paginationRange(pagination);
    let builder = supabase.from("bills").select("*", { count: "exact" }).eq("bill_type", "walkin");
    if (filters.fromDate) builder = builder.gte("created_at", filters.fromDate);
    if (filters.toDate) builder = builder.lte("created_at", filters.toDate);
    if (filters.search && filters.search.trim()) {
      const q = filters.search.trim();
      builder = builder.or(`walkin_bill_code.ilike.%${q}%,customer_name.ilike.%${q}%`);
    }
    const { data, error, count } = await builder.order("created_at", { ascending: false }).range(from, to);
    if (error) return mapPostgresError(error);
    const items = await Promise.all((data ?? []).map(async (row) => withWalkinBalance(await withServedBy(mapWalkinBill(row)))));
    return ok(toPaginated(items, count ?? items.length, page, pageSize));
  },

  async getWalkinBill(billId) {
    const { data, error } = await supabase.from("bills").select("*").eq("id", billId).eq("bill_type", "walkin").maybeSingle();
    if (error) return mapPostgresError(error);
    if (!data) return { ok: false, code: "NOT_FOUND", message: "Walk-in bill not found." };
    const { data: itemRows, error: itemsError } = await supabase.from("bill_items").select("*").eq("bill_id", billId);
    if (itemsError) return mapPostgresError(itemsError);
    const bill = await withWalkinBalance(await withServedBy(mapWalkinBill(data)));
    return ok({ bill, items: (itemRows ?? []).map(mapWalkinBillItem) });
  },

  async voidWalkinBill(billId, reason) {
    const { error } = await supabase.rpc("void_walkin_bill", { p_bill_id: billId, p_reason: reason });
    if (error) return mapPostgresError(error);
    const { data, error: readError } = await supabase.from("bills").select("*").eq("id", billId).maybeSingle();
    if (readError || !data) return { ok: false, code: "UNKNOWN_ERROR", message: "Failed to load voided walk-in bill." };
    return ok(await withWalkinBalance(await withServedBy(mapWalkinBill(data))));
  },

  // -------------------------------------------------------------------
  // Walk-in services catalog (Addendum 14A) — admin writes, pharmacy+admin read active.
  // -------------------------------------------------------------------
  async getWalkinServices(includeInactive) {
    let builder = supabase.from("walkin_services").select("*");
    if (!includeInactive) builder = builder.eq("is_active", true);
    const { data, error } = await builder.order("name");
    if (error) return mapPostgresError(error);
    return ok((data ?? []).map(mapWalkinService));
  },

  async createWalkinService(name, defaultPrice) {
    const { data, error } = await supabase.rpc("create_walkin_service", { p_name: name, p_default_price: defaultPrice });
    if (error) return mapPostgresError(error);
    const { data: row } = await supabase.from("walkin_services").select("*").eq("id", data).maybeSingle();
    return ok(mapWalkinService(row!));
  },

  async renameWalkinService(id, name) {
    const { error } = await supabase.rpc("rename_walkin_service", { p_id: id, p_name: name });
    if (error) return mapPostgresError(error);
    const { data: row } = await supabase.from("walkin_services").select("*").eq("id", id).maybeSingle();
    return ok(mapWalkinService(row!));
  },

  async repriceWalkinService(id, newPrice) {
    const { error } = await supabase.rpc("reprice_walkin_service", { p_id: id, p_new_price: newPrice });
    if (error) return mapPostgresError(error);
    const { data: row } = await supabase.from("walkin_services").select("*").eq("id", id).maybeSingle();
    return ok(mapWalkinService(row!));
  },

  async deactivateWalkinService(id) {
    const { error } = await supabase.rpc("deactivate_walkin_service", { p_id: id });
    if (error) return mapPostgresError(error);
    return ok(undefined);
  },

  async reactivateWalkinService(id) {
    const { error } = await supabase.rpc("reactivate_walkin_service", { p_id: id });
    if (error) return mapPostgresError(error);
    return ok(undefined);
  },

  // -------------------------------------------------------------------
  // Pending (partial) payments ledger (Addendum 17, Part A).
  // -------------------------------------------------------------------
  async getPatientHistory(patientId, limit = 20, before) {
    const { data, error } = await supabase.rpc("get_patient_history", {
      p_patient_id: patientId,
      p_limit: limit,
      p_before: before ?? null,
    });
    if (error) return mapPostgresError(error);
    const rows: PatientHistoryVisit[] = (data ?? []).map(
      (row: {
        visit_id: string;
        visit_date: string;
        doctor_name: string;
        vitals: Record<string, unknown> | null;
        symptoms: string[];
        diagnoses: string[];
        medicines: Array<{ name: string; quantity: number; isPack: boolean; instructions: string | null }>;
        tests: string[];
      }) => ({
        visitId: row.visit_id,
        visitDate: row.visit_date,
        doctorName: row.doctor_name,
        vitals: row.vitals,
        symptoms: row.symptoms ?? [],
        diagnoses: row.diagnoses ?? [],
        medicines: (row.medicines ?? []).map((m) => ({ name: m.name, quantity: Number(m.quantity), isPack: m.isPack, instructions: m.instructions ?? undefined })),
        tests: row.tests ?? [],
      }),
    );
    return ok(rows);
  },

  async markPatientHistoryViewed(patientId) {
    const { error } = await supabase.rpc("mark_patient_history_viewed", { p_patient_id: patientId });
    if (error) return mapPostgresError(error);
    return ok(undefined);
  },

  async listDoctorSeenPatients(doctorId) {
    const { data, error } = await supabase.rpc("list_doctor_seen_patients", { p_doctor_id: doctorId ?? null });
    if (error) return mapPostgresError(error);
    const rows: DoctorSeenPatient[] = (data ?? []).map(
      (row: {
        patient_id: string;
        patient_code: string;
        patient_name: string;
        patient_phone_display: string;
        doctor_id: string;
        last_visit_at: string;
        visit_count: number;
      }) => ({
        patientId: row.patient_id,
        patientCode: row.patient_code,
        patientName: row.patient_name,
        patientPhoneDisplay: row.patient_phone_display,
        doctorId: row.doctor_id,
        lastVisitAt: row.last_visit_at,
        visitCount: Number(row.visit_count),
      }),
    );
    return ok(rows);
  },

  async getDoctorVisitStats(period, doctorId) {
    const { data, error } = await supabase.rpc("doctor_visit_stats", { p_period: period, p_doctor_id: doctorId ?? null });
    if (error) return mapPostgresError(error);
    const row = (data ?? [])[0] as
      | { doctor_id: string | null; period_visits: number; period_unique_patients: number; previous_period_visits: number; previous_period_unique_patients: number }
      | undefined;
    return ok({
      doctorId: row?.doctor_id ?? null,
      periodVisits: Number(row?.period_visits ?? 0),
      periodUniquePatients: Number(row?.period_unique_patients ?? 0),
      previousPeriodVisits: Number(row?.previous_period_visits ?? 0),
      previousPeriodUniquePatients: Number(row?.previous_period_unique_patients ?? 0),
    });
  },

  async getBalance(identity) {
    const { data, error } = await supabase.rpc("get_balance", {
      p_patient_id: "patientId" in identity ? identity.patientId : null,
      p_customer_phone: "customerPhone" in identity ? identity.customerPhone : null,
    });
    if (error) return mapPostgresError(error);
    const rows: ReceivableBalance[] = (data ?? []).map((row: { scope: string; balance: number }) => ({
      scope: row.scope as ReceivableBalance["scope"],
      balance: Number(row.balance),
    }));
    return ok(rows);
  },

  async receivePendingPayment(input) {
    const { data, error } = await supabase.rpc("receive_pending_payment", {
      p_scope: input.scope,
      p_amount: input.amount,
      p_idempotency_key: input.idempotencyKey,
      p_patient_id: "patientId" in input.identity ? input.identity.patientId : null,
      p_customer_phone: "customerPhone" in input.identity ? input.identity.customerPhone : null,
      p_note: input.note ?? null,
    });
    if (error) return mapPostgresError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return ok({ entryId: row.entry_id as string, newBalance: Number(row.new_balance) });
  },

  async writeOffPending(input) {
    const { data, error } = await supabase.rpc("write_off_pending", {
      p_scope: input.scope,
      p_amount: input.amount,
      p_reason: input.reason,
      p_patient_id: "patientId" in input.identity ? input.identity.patientId : null,
      p_customer_phone: "customerPhone" in input.identity ? input.identity.customerPhone : null,
    });
    if (error) return mapPostgresError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return ok({ entryId: row.entry_id as string, newBalance: Number(row.new_balance) });
  },

  async getVisitMedicineBalance(visitId) {
    const { data, error } = await supabase.rpc("get_visit_medicine_balance", { p_visit_id: visitId });
    if (error) return mapPostgresError(error);
    return ok(Number(data));
  },

  async receiveMedicinePaymentForVisit(input) {
    const { data, error } = await supabase.rpc("receive_medicine_payment_for_visit", {
      p_visit_id: input.visitId,
      p_amount: input.amount,
      p_idempotency_key: input.idempotencyKey,
      p_note: input.note ?? null,
    });
    if (error) return mapPostgresError(error);
    const row = Array.isArray(data) ? data[0] : data;
    return ok({ entryId: row.entry_id as string, newBalance: Number(row.new_balance) });
  },

  async getVisitLedgerSummary(visitId, scope) {
    const { data, error } = await supabase.rpc("get_visit_ledger_summary", { p_visit_id: visitId, p_scope: scope });
    if (error) return mapPostgresError(error);
    const row = (Array.isArray(data) ? data[0] : data) as { total_due: number; total_paid: number; total_written_off: number; pending: number } | undefined;
    const summary: LedgerSummary = {
      totalDue: Number(row?.total_due ?? 0),
      totalPaid: Number(row?.total_paid ?? 0),
      totalWrittenOff: Number(row?.total_written_off ?? 0),
      pending: Number(row?.pending ?? 0),
    };
    return ok(summary);
  },

  async getWalkinLedgerSummary(billId) {
    const { data, error } = await supabase.rpc("get_walkin_ledger_summary", { p_bill_id: billId });
    if (error) return mapPostgresError(error);
    const row = (Array.isArray(data) ? data[0] : data) as { total_due: number; total_paid: number; total_written_off: number; pending: number } | undefined;
    const summary: LedgerSummary = {
      totalDue: Number(row?.total_due ?? 0),
      totalPaid: Number(row?.total_paid ?? 0),
      totalWrittenOff: Number(row?.total_written_off ?? 0),
      pending: Number(row?.pending ?? 0),
    };
    return ok(summary);
  },

  async listReceivables() {
    const { data, error } = await supabase.rpc("list_receivables");
    if (error) return mapPostgresError(error);
    const rows: ReceivableListRow[] = (data ?? []).map(
      (row: { scope: string; display_name: string; balance: number; last_activity_at: string; patient_id: string | null; customer_phone: string | null }) => ({
        scope: row.scope as ReceivableListRow["scope"],
        displayName: row.display_name,
        balance: Number(row.balance),
        lastActivityAt: row.last_activity_at,
        patientId: row.patient_id ?? undefined,
        customerPhone: row.customer_phone ?? undefined,
      }),
    );
    return ok(rows);
  },

  async listChargesReceivables() {
    const { data, error } = await supabase.rpc("list_charges_receivables");
    if (error) return mapPostgresError(error);
    const rows: ChargesReceivableRow[] = (data ?? []).map(
      (row: { patient_id: string; patient_name: string; patient_code: string; phone_display: string; balance: number; last_visit_at: string | null }) => ({
        patientId: row.patient_id,
        patientName: row.patient_name,
        patientCode: row.patient_code,
        phoneDisplay: row.phone_display,
        balance: Number(row.balance),
        lastVisitAt: row.last_visit_at,
      }),
    );
    return ok(rows);
  },

  async listReceivableEntries(scope, identity) {
    const { data, error } = await supabase.rpc("list_receivable_entries", {
      p_scope: scope,
      p_patient_id: "patientId" in identity ? identity.patientId : null,
      p_customer_phone: "customerPhone" in identity ? identity.customerPhone : null,
    });
    if (error) return mapPostgresError(error);
    const rows: ReceivableEntryRow[] = (data ?? []).map((row: { created_at: string; entry_type: string; amount: number; note: string | null; created_by_name: string }) => ({
      createdAt: row.created_at,
      entryType: row.entry_type as ReceivableEntryRow["entryType"],
      amount: Number(row.amount),
      note: row.note ?? undefined,
      createdByName: row.created_by_name,
    }));
    return ok(rows);
  },
};

/** Buckets a dispensed-at timestamp into its Karachi-calendar period key + display label — kept identical to the mock adapter's logic. */
function salesPeriodFor(date: Date, groupBy: "day" | "week" | "month"): { key: string; label: string } {
  const dayKey = karachiDateKey(date);
  const [y, m, d] = dayKey.split("-").map(Number);
  if (groupBy === "day") {
    return { key: dayKey, label: new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) };
  }
  if (groupBy === "month") {
    const key = `${y}-${String(m).padStart(2, "0")}-01`;
    return { key, label: new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric" }) };
  }
  const dateUtc = new Date(Date.UTC(y, m - 1, d));
  const dow = dateUtc.getUTCDay();
  const diffToMonday = dow === 0 ? 6 : dow - 1;
  const monday = new Date(dateUtc.getTime() - diffToMonday * 24 * 60 * 60_000);
  const sunday = new Date(monday.getTime() + 6 * 24 * 60 * 60_000);
  const mondayKey = `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, "0")}-${String(monday.getUTCDate()).padStart(2, "0")}`;
  const fmt = (dt: Date) => dt.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
  return { key: mondayKey, label: `${fmt(monday)} – ${fmt(sunday)}, ${sunday.getUTCFullYear()}` };
}
