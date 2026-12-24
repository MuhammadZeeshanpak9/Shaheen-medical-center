import type {
  AppSettings,
  AuditLogReadableRow,
  AuditLogRow,
  Bill,
  BillItem,
  ChargesSummary,
  ChargeLineType,
  DataContract,
  DoctorVisitStats,
  DoctorVisitStatsPeriod,
  ErrorCode,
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
  ReceivableScope,
  Result,
  Role,
  SalesReport,
  SalesReportRow,
  StoredVisit,
  UserProfile,
  Visit,
  VisitChargeLine,
  WalkinBill,
  WalkinBillLine,
  WalkinBillLineInput,
  WalkinServiceCatalogItem,
  WhatsappReminder,
} from "@/lib/data/contract";
import { isValidTransition, canCancel, canReopen } from "@/lib/visit-status";
import { karachiDateKey, karachiDayBounds, karachiWeekBounds, karachiMonthBounds, isSameKarachiDay } from "@/lib/datetime";
import { normalizePkPhone } from "@/lib/phone";
import { packToBaseUnits, lineTotal, sumTotals, roundMoney } from "@/lib/money";
import { getState, mutateState, resetDemoData } from "./store";
import type { MockStockMovement, MockReceivableEntry } from "./store";
import { mockId } from "./ids";
import { matchesPatientSearch, nextPatientCode, scopePatientForRole, scopeVisitForRole } from "./helpers";
import { publishVisitEvent } from "./realtime";
import { applyDevLatencyAndFaults } from "./dev-controls";
import { readSessionCookieClient, setSessionCookie, clearSessionCookie } from "./session";
import { createWalkinBillSchema, voidWalkinBillSchema, walkinServiceNameSchema, walkinServicePriceSchema } from "@/lib/validation/walkin-bill";

function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}
function fail<T>(code: ErrorCode, message: string, details?: unknown): Result<T> {
  return { ok: false, code, message, details };
}

function paginate<T>(items: T[], pagination?: PaginationParams): Paginated<T> {
  const page = pagination?.page ?? 1;
  const pageSize = pagination?.pageSize ?? 20;
  const start = (page - 1) * pageSize;
  return { items: items.slice(start, start + pageSize), total: items.length, page, pageSize };
}

function addAudit(actor: UserProfile, action: string, entityType: string, entityId: string, details?: unknown) {
  mutateState((draft) => {
    draft.auditLog.unshift({
      id: mockId("audit"),
      actorId: actor.id,
      actorName: actor.fullName,
      action,
      entityType,
      entityId,
      details,
      createdAt: new Date().toISOString(),
    });
  });
}

async function getCallerOrFail(): Promise<Result<UserProfile> | UserProfile> {
  const userId = readSessionCookieClient();
  if (!userId) return fail("UNAUTHENTICATED", "Not signed in.");
  const user = getState().users.find((u) => u.id === userId && u.isActive);
  if (!user) return fail("UNAUTHENTICATED", "Session is invalid or user deactivated.");
  return user;
}

function isUserProfile(x: UserProfile | Result<UserProfile>): x is UserProfile {
  return !("ok" in x);
}

async function withCaller<T>(fn: (caller: UserProfile) => Promise<Result<T>> | Result<T>): Promise<Result<T>> {
  const faults = await applyDevLatencyAndFaults(false);
  if (faults.offline) return fail("UNKNOWN_ERROR", "Network unavailable (simulated).");
  const callerOrErr = await getCallerOrFail();
  if (!isUserProfile(callerOrErr)) return callerOrErr as unknown as Result<T>;
  return fn(callerOrErr);
}

async function withCallerMutation<T>(fn: (caller: UserProfile) => Promise<Result<T>> | Result<T>): Promise<Result<T>> {
  const faults = await applyDevLatencyAndFaults(true);
  if (faults.offline) return fail("UNKNOWN_ERROR", "Network unavailable (simulated).");
  if (faults.failed) return fail("UNKNOWN_ERROR", "Save failed (simulated). Please retry.");
  const callerOrErr = await getCallerOrFail();
  if (!isUserProfile(callerOrErr)) return callerOrErr as unknown as Result<T>;
  return fn(callerOrErr);
}

function forbidden<T>(): Result<T> {
  return fail("FORBIDDEN", "You do not have permission to perform this action.");
}

function visitVisibleToCaller(visit: StoredVisit, caller: UserProfile): boolean {
  switch (caller.role) {
    case "doctor":
      return visit.doctorId === caller.id;
    case "pharmacy":
      return (visit.status === "prescribed" && !!visit.chargesFinalizedAt) || visit.status === "dispensed";
    case "receptionist":
    case "admin":
      return true;
  }
}

/**
 * Denormalizes patient name/code onto a stored visit at read time, so a later
 * patient edit is always reflected — never stored redundantly on the visit itself.
 */
function withPatientInfo(visit: StoredVisit): Visit {
  const patient = getState().patients.find((p) => p.id === visit.patientId);
  return { ...visit, patientName: patient?.fullName ?? "Unknown patient", patientCode: patient?.patientCode ?? "" };
}

function withPatientInfoMany(visits: StoredVisit[]): Visit[] {
  return visits.map(withPatientInfo);
}

/** Who created a walk-in bill — read from the walkin_bill_created audit row (no dedicated column; see WalkinBill.servedByUsername). */
function servedByUsernameFor(billId: string): string | undefined {
  const row = getState().auditLog.find((a) => a.action === "walkin_bill_created" && a.entityId === billId);
  if (!row) return undefined;
  return getState().users.find((u) => u.id === row.actorId)?.username;
}

function withServedBy(bill: WalkinBill & { idempotencyKey?: string }): WalkinBill {
  const { idempotencyKey: _idempotencyKey, ...rest } = bill;
  return { ...rest, servedByUsername: servedByUsernameFor(bill.id) };
}

/** Buckets a dispensed-at timestamp into its Karachi-calendar period key + display label, for the sales report. */
function salesPeriodFor(date: Date, groupBy: "day" | "week" | "month"): { key: string; label: string } {
  const dayKey = karachiDateKey(date); // "YYYY-MM-DD" in Karachi time
  const [y, m, d] = dayKey.split("-").map(Number);
  if (groupBy === "day") {
    return { key: dayKey, label: new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) };
  }
  if (groupBy === "month") {
    const key = `${y}-${String(m).padStart(2, "0")}-01`;
    return { key, label: new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric" }) };
  }
  // week: Monday-start week containing this Karachi calendar day.
  const dateUtc = new Date(Date.UTC(y, m - 1, d));
  const dow = dateUtc.getUTCDay(); // 0 = Sunday
  const diffToMonday = dow === 0 ? 6 : dow - 1;
  const monday = new Date(dateUtc.getTime() - diffToMonday * 24 * 60 * 60_000);
  const sunday = new Date(monday.getTime() + 6 * 24 * 60 * 60_000);
  const mondayKey = `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, "0")}-${String(monday.getUTCDate()).padStart(2, "0")}`;
  const fmt = (dt: Date) => dt.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
  return { key: mondayKey, label: `${fmt(monday)} – ${fmt(sunday)}, ${sunday.getUTCFullYear()}` };
}

function chargesSummaryFor(visitId: string): ChargesSummary {
  const visit = getState().visits.find((v) => v.id === visitId);
  const lines = getState()
    .visitCharges.filter((c) => c.visitId === visitId)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const total = roundMoney(lines.reduce((sum, l) => sum + (l.amount ?? 0), 0));
  // Addendum 27: names only, no prices — dedup against any legacy 'test'
  // visit_charges lines (a pre-Addendum-27 finalized visit) by testId, so a
  // legacy visit never double-lists the same test.
  const legacyTestIds = new Set(lines.filter((l) => l.lineType === "test" && l.testId).map((l) => l.testId!));
  const testsState = getState().tests;
  const prescribedTestNames = visit
    ? visit.testIds
        .filter((id) => !legacyTestIds.has(id))
        .map((id) => testsState.find((t) => t.id === id)?.name)
        .filter((n): n is string => !!n)
    : [];
  return { visitId, lines, total, finalized: !!visit?.chargesFinalizedAt, prescribedTestNames };
}

// -------------------------------------------------------------------
// Pending (partial) payments ledger (Addendum 17, Part A) — mirrors the SQL
// side's receivable_entries + get_balance/receive_pending_payment/write_off_pending.
// -------------------------------------------------------------------
type ReceivableIdentity = { patientId: string } | { customerPhone: string };

function balanceFor(scope: ReceivableScope, identity: ReceivableIdentity): number {
  const entries = getState().receivableEntries.filter((e) => {
    if (e.scope !== scope) return false;
    if ("patientId" in identity) return e.patientId === identity.patientId;
    return e.customerPhone === identity.customerPhone;
  });
  const sumOf = (type: "due" | "payment" | "writeoff") => entries.filter((e) => e.entryType === type).reduce((sum, e) => sum + e.amount, 0);
  return roundMoney(sumOf("due") - sumOf("payment") - sumOf("writeoff"));
}

function allowedReadScopesFor(role: Role): ReceivableScope[] {
  if (role === "receptionist") return ["charges", "medicine"];
  if (role === "pharmacy") return ["medicine", "walkin"];
  if (role === "admin") return ["charges", "medicine", "walkin"];
  return [];
}

/** Appends a ledger entry directly (bypasses the public RPC-equivalent validation — used only from trusted billing-flow call sites). */
function pushReceivableEntry(entry: Omit<MockReceivableEntry, "id" | "createdAt">): void {
  mutateState((draft) => {
    draft.receivableEntries.push({ ...entry, id: mockId("recv"), createdAt: new Date().toISOString() });
  });
}

/**
 * Syncs the visit_charges draft against the visit's current ordered tests.
 * Runs every time finishVisit runs (first Finish, or after a doctor reopen),
 * never once charges are finalized (Addendum 8, correction A):
 *  - consultation line: created once; existing amount is left untouched.
 *  - "other" lines: never touched.
 * Addendum 27: tests are billed at pharmacy, never at reception — this sync
 * no longer creates 'test' lines for ordered tests at all. It still removes
 * any EXISTING 'test' line (stale data from before this migration, or from
 * re-finishing a visit that has one) while charges are not yet finalized,
 * mirroring the SQL migration's finish_visit replacement exactly.
 * Idempotent — running it twice in a row is a no-op.
 */
function syncChargesDraft(visit: StoredVisit): void {
  mutateState((draft) => {
    const existing = draft.visitCharges.filter((c) => c.visitId === visit.id);

    const hasConsultationLine = existing.some((c) => c.lineType === "consultation");
    if (!hasConsultationLine) {
      draft.visitCharges.push({
        id: mockId("vc"),
        visitId: visit.id,
        lineType: "consultation",
        description: "Consultation",
        amount: visit.consultationFee,
        testId: null,
        customText: null,
        sortOrder: 0,
      });
    }

    // Remove any existing 'test' line — stale pre-Addendum-27 data, or a
    // leftover from a prior finish of this same visit.
    const testLines = existing.filter((c) => c.lineType === "test");
    for (const line of testLines) {
      const idx = draft.visitCharges.findIndex((c) => c.id === line.id);
      if (idx !== -1) draft.visitCharges.splice(idx, 1);
    }
    // "other" lines are never touched by this sync — nothing to do for them.
  });
}

export const mockAdapter: DataContract = {
  // -------------------------------------------------------------------
  // Auth
  // -------------------------------------------------------------------
  async getCurrentUser() {
    const userId = readSessionCookieClient();
    if (!userId) return ok(null);
    const user = getState().users.find((u) => u.id === userId);
    if (!user || !user.isActive) return ok(null);
    return ok(user);
  },

  async signIn(username, password) {
    const faults = await applyDevLatencyAndFaults(false);
    if (faults.offline) return fail("UNKNOWN_ERROR", "Network unavailable (simulated).");
    const normalized = username.trim().toLowerCase();
    const state = getState();
    const user = state.users.find((u) => u.username.toLowerCase() === normalized);
    if (!user) return fail("VALIDATION_ERROR", "Invalid username or password.");
    if (!user.isActive) return fail("FORBIDDEN", "This account has been deactivated.");
    if (state.passwords[user.id] !== password) return fail("VALIDATION_ERROR", "Invalid username or password.");
    setSessionCookie(user.id);
    return ok(user);
  },

  async signOut() {
    clearSessionCookie();
    return ok(undefined);
  },

  // -------------------------------------------------------------------
  // Patients
  // -------------------------------------------------------------------
  async searchPatients(query, pagination) {
    return withCaller((caller) => {
      const state = getState();
      const matches = state.patients.filter((p) => matchesPatientSearch(p, query));
      const scoped = matches.map((p) => scopePatientForRole(p, caller.role));
      return ok(paginate(scoped, pagination));
    });
  },

  async getPatient(id) {
    return withCaller((caller) => {
      const patient = getState().patients.find((p) => p.id === id);
      if (!patient) return fail("NOT_FOUND", "Patient not found.");
      if (caller.role === "doctor") {
        const hasVisit = getState().visits.some((v) => v.patientId === id && v.doctorId === caller.id);
        if (!hasVisit) return forbidden<Patient | PharmacyPatientView>();
      }
      return ok(scopePatientForRole(patient, caller.role));
    });
  },

  async updatePatient(id, input) {
    return withCallerMutation((caller) => {
      if (caller.role === "pharmacy" || caller.role === "doctor") return forbidden<Patient>();
      let updated: Patient | undefined;
      mutateState((draft) => {
        const patient = draft.patients.find((p) => p.id === id);
        if (!patient) return;
        if (input.phone) {
          const normalized = normalizePkPhone(input.phone);
          if (!normalized) return;
          patient.phone = normalized;
          patient.phoneDisplay = input.phone;
        }
        Object.assign(patient, {
          fullName: input.fullName ?? patient.fullName,
          age: input.age ?? patient.age,
          gender: input.gender ?? patient.gender,
          address: input.address ?? patient.address,
        });
        updated = patient;
      });
      if (!updated) return fail("NOT_FOUND", "Patient not found.");
      addAudit(caller, "patient_updated", "patient", id, input);
      return ok(updated);
    });
  },

  async getPatientVisitHistory(patientId, pagination) {
    return withCaller((caller) => {
      if (caller.role === "doctor") {
        const hasVisit = getState().visits.some((v) => v.patientId === patientId && v.doctorId === caller.id);
        if (!hasVisit) return forbidden<Paginated<Visit>>();
      }
      if (caller.role === "pharmacy") return forbidden<Paginated<Visit>>();
      const visits = getState()
        .visits.filter((v) => v.patientId === patientId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return ok(paginate(withPatientInfoMany(visits), pagination));
    });
  },

  // Addendum 17, Part B: any doctor (cross-doctor, unlike getPatientVisitHistory
  // above which requires the calling doctor to already have a visit with this
  // patient) or admin — finished visits only, never money fields. Mirrors
  // get_patient_history's SQL semantics exactly.
  async getPatientHistory(patientId, limit = 20, before) {
    return withCaller((caller) => {
      if (caller.role !== "doctor" && caller.role !== "admin") return forbidden<PatientHistoryVisit[]>();
      // Addendum 20, item 4b: clamp rather than reject — mirrors get_patient_history's SQL-side clamp.
      const clampedLimit = Math.max(1, Math.min(limit ?? 20, 50));
      const state = getState();
      const rows = state.visits
        .filter((v) => v.patientId === patientId && (v.status === "prescribed" || v.status === "dispensed"))
        .filter((v) => !before || (v.prescribedAt ?? v.createdAt) < before)
        .sort((a, b) => (b.prescribedAt ?? b.createdAt).localeCompare(a.prescribedAt ?? a.createdAt))
        .slice(0, clampedLimit);
      const result: PatientHistoryVisit[] = rows.map((v) => {
        const doctor = state.users.find((u) => u.id === v.doctorId);
        return {
          visitId: v.id,
          visitDate: v.prescribedAt ?? v.createdAt,
          doctorName: doctor?.fullName ?? "Unknown",
          vitals: v.vitals ?? null,
          symptoms: v.symptomIds.map((id) => state.symptoms.find((s) => s.id === id)?.name).filter((n): n is string => !!n),
          diagnoses: v.diagnosisIds.map((id) => state.diagnoses.find((d) => d.id === id)?.name).filter((n): n is string => !!n),
          medicines: v.medicines.map((m) => ({ name: m.medicineName, quantity: m.quantity, isPack: m.isPack, instructions: m.instructions })),
          tests: v.testIds.map((id) => state.tests.find((t) => t.id === id)?.name).filter((n): n is string => !!n),
        };
      });
      return ok(result);
    });
  },

  // Addendum 17, Part B: writes exactly one audit_log row per panel OPEN —
  // the UI calls this once when a history panel is opened, never on
  // pagination ("show more") steps, which only call getPatientHistory above.
  async markPatientHistoryViewed(patientId) {
    return withCallerMutation((caller) => {
      if (caller.role !== "doctor" && caller.role !== "admin") return forbidden<void>();
      addAudit(caller, "patient_history_viewed", "patient", patientId);
      return ok(undefined);
    });
  },

  // Addendum 23, Phase 2, Stage 4: the doctor portal's "Seen patients" tab.
  // Mirrors getDoctorVisitStats' ownership-scoping precedent exactly — a
  // doctor caller is forced onto their own id (never another doctor's
  // patients), admin may pass any doctorId or omit it for every doctor's
  // seen patients combined. Never a money field.
  async listDoctorSeenPatients(doctorId) {
    return withCaller((caller) => {
      if (caller.role !== "doctor" && caller.role !== "admin") return forbidden<DoctorSeenPatient[]>();
      const targetDoctorId = caller.role === "doctor" ? caller.id : (doctorId ?? null);

      const state = getState();
      const finished = state.visits.filter(
        (v) => (v.status === "prescribed" || v.status === "dispensed") && (!targetDoctorId || v.doctorId === targetDoctorId),
      );

      const byPatientAndDoctor = new Map<string, { visits: typeof finished }>();
      for (const v of finished) {
        const key = `${v.patientId}:${v.doctorId}`;
        const entry = byPatientAndDoctor.get(key);
        if (entry) entry.visits.push(v);
        else byPatientAndDoctor.set(key, { visits: [v] });
      }

      const rows: DoctorSeenPatient[] = [...byPatientAndDoctor.entries()]
        .map(([key, { visits }]) => {
          const [patientId, docId] = key.split(":");
          const patient = state.patients.find((p) => p.id === patientId);
          const lastVisitAt = visits.map((v) => v.prescribedAt ?? v.createdAt).sort().at(-1)!;
          return {
            patientId,
            patientCode: patient?.patientCode ?? "",
            patientName: patient?.fullName ?? "Unknown patient",
            patientPhoneDisplay: patient?.phoneDisplay ?? "",
            doctorId: docId,
            lastVisitAt,
            visitCount: visits.length,
          };
        })
        .sort((a, b) => b.lastVisitAt.localeCompare(a.lastVisitAt));

      return ok(rows);
    });
  },

  // Addendum 17, Part C: mirrors doctor_visit_stats' SQL semantics exactly —
  // FINISHED visits only, bucketed by prescribedAt in Asia/Karachi, Monday-
  // start weeks, calendar months, current + previous-equivalent period.
  async getDoctorVisitStats(period: DoctorVisitStatsPeriod, doctorId?: string) {
    return withCaller((caller) => {
      if (caller.role !== "doctor" && caller.role !== "admin") return forbidden<DoctorVisitStats>();
      const targetDoctorId = caller.role === "doctor" ? caller.id : (doctorId ?? null);

      const now = new Date();
      const bounds = period === "day" ? karachiDayBounds(now) : period === "week" ? karachiWeekBounds(now) : karachiMonthBounds(now);
      const periodLengthMs = bounds.endUtc.getTime() - bounds.startUtc.getTime();
      const prevStart = new Date(bounds.startUtc.getTime() - periodLengthMs);
      const prevEnd = bounds.startUtc;

      const state = getState();
      const finished = state.visits.filter((v) => (v.status === "prescribed" || v.status === "dispensed") && (!targetDoctorId || v.doctorId === targetDoctorId));

      function countFor(startUtc: Date, endUtc: Date) {
        const inRange = finished.filter((v) => {
          const t = new Date(v.prescribedAt ?? v.createdAt);
          return t >= startUtc && t < endUtc;
        });
        return { visits: inRange.length, uniquePatients: new Set(inRange.map((v) => v.patientId)).size };
      }

      const current = countFor(bounds.startUtc, bounds.endUtc);
      const previous = countFor(prevStart, prevEnd);

      return ok({
        doctorId: targetDoctorId,
        periodVisits: current.visits,
        periodUniquePatients: current.uniquePatients,
        previousPeriodVisits: previous.visits,
        previousPeriodUniquePatients: previous.uniquePatients,
      } satisfies DoctorVisitStats);
    });
  },

  // -------------------------------------------------------------------
  // Visits
  // -------------------------------------------------------------------
  async registerPatientAndVisit(input) {
    return withCallerMutation((caller) => {
      if (caller.role !== "receptionist" && caller.role !== "admin") return forbidden();
      const normalizedPhone = normalizePkPhone(input.phone);
      if (!normalizedPhone) return fail("VALIDATION_ERROR", "Invalid phone number.", { field: "phone" });
      if (!input.fullName.trim()) return fail("VALIDATION_ERROR", "Full name is required.", { field: "fullName" });

      const doctor = getState().users.find((u) => u.id === input.doctorId && u.role === "doctor" && u.isActive);
      if (!doctor) return fail("VALIDATION_ERROR", "Selected doctor is not available.", { field: "doctorId" });

      let result: { patient: Patient; visit: StoredVisit } | undefined;
      mutateState((draft) => {
        const code = nextPatientCode(draft.patientSequence);
        draft.patientSequence += 1;
        const patient: Patient = {
          id: mockId("patient"),
          patientCode: code,
          fullName: input.fullName.trim(),
          phone: normalizedPhone,
          phoneDisplay: input.phone,
          age: input.age,
          gender: input.gender,
          address: input.address,
          createdAt: new Date().toISOString(),
        };
        draft.patients.push(patient);

        const visit: StoredVisit = {
          id: mockId("visit"),
          patientId: patient.id,
          doctorId: doctor.id,
          createdBy: caller.id,
          status: "waiting",
          consultationFee: input.consultationFee,
          symptomIds: [],
          diagnosisIds: [],
          testIds: [],
          medicines: [],
          createdAt: new Date().toISOString(),
        };
        draft.visits.push(visit);
        result = { patient, visit };
      });

      if (!result) return fail("UNKNOWN_ERROR", "Failed to register patient.");
      addAudit(caller, "patient_created", "patient", result.patient.id);
      addAudit(caller, "visit_created", "visit", result.visit.id);
      publishVisitEvent({ type: "visit_changed", visitId: result.visit.id, recipients: { userIds: [doctor.id], roles: ["receptionist"] } });
      return ok({ patient: result.patient, visit: withPatientInfo(result.visit) });
    });
  },

  async createVisitForPatient(patientId, doctorId, consultationFee) {
    return withCallerMutation((caller) => {
      if (caller.role !== "receptionist" && caller.role !== "admin") return forbidden();

      const patient = getState().patients.find((p) => p.id === patientId);
      if (!patient) return fail("NOT_FOUND", "Patient not found.");

      const openVisit = getState().visits.find((v) => v.patientId === patientId && v.status !== "dispensed" && v.status !== "cancelled");
      if (openVisit) {
        return fail("OPEN_VISIT_EXISTS", "This patient already has an open visit.", {
          visitId: openVisit.id,
          status: openVisit.status,
          doctorId: openVisit.doctorId,
          createdAt: openVisit.createdAt,
        });
      }

      const doctor = getState().users.find((u) => u.id === doctorId && u.role === "doctor" && u.isActive);
      if (!doctor) return fail("VALIDATION_ERROR", "Selected doctor is not available.", { field: "doctorId" });

      let visit: StoredVisit | undefined;
      mutateState((draft) => {
        visit = {
          id: mockId("visit"),
          patientId,
          doctorId,
          createdBy: caller.id,
          status: "waiting",
          consultationFee,
          symptomIds: [],
          diagnosisIds: [],
          testIds: [],
          medicines: [],
          createdAt: new Date().toISOString(),
        };
        draft.visits.push(visit);
      });

      if (!visit) return fail("UNKNOWN_ERROR", "Failed to create visit.");
      addAudit(caller, "visit_created", "visit", visit.id);
      publishVisitEvent({ type: "visit_changed", visitId: visit.id, recipients: { userIds: [doctorId], roles: ["receptionist"] } });
      return ok(withPatientInfo(visit));
    });
  },

  async getVisit(visitId) {
    return withCaller((caller) => {
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail<Visit>("NOT_FOUND", "Visit not found.");
      if (!visitVisibleToCaller(visit, caller)) return forbidden<Visit>();
      const patientPhone = getState().patients.find((p) => p.id === visit.patientId)?.phone;
      return ok(scopeVisitForRole(withPatientInfo(visit), caller.role, patientPhone) as Visit);
    });
  },

  async getTodayVisits(pagination) {
    return withCaller((caller) => {
      if (caller.role === "doctor" || caller.role === "pharmacy") return forbidden<Paginated<Visit>>();
      // Addendum 23, 1.2c/G6: today (Asia/Karachi boundary) PLUS every still-open
      // visit regardless of creation date — mirrors the Supabase adapter's fix.
      const now = new Date();
      const visits = getState()
        .visits.filter((v) => isSameKarachiDay(new Date(v.createdAt), now) || v.status === "waiting" || v.status === "in_consultation" || v.status === "prescribed")
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return ok(paginate(withPatientInfoMany(visits), pagination));
    });
  },

  async getDoctorQueue(doctorId) {
    return withCaller((caller) => {
      if (caller.role === "doctor" && caller.id !== doctorId) return forbidden<Visit[]>();
      if (caller.role === "pharmacy" || caller.role === "receptionist") return forbidden<Visit[]>();
      const visits = getState().visits.filter((v) => v.doctorId === doctorId && (v.status === "waiting" || v.status === "in_consultation"));
      return ok(withPatientInfoMany(visits));
    });
  },

  async startConsultation(visitId) {
    return withCallerMutation((caller) => {
      if (caller.role !== "doctor") return forbidden<Visit>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      if (visit.doctorId !== caller.id) return forbidden<Visit>();
      // Addendum 19: a re-entry on a visit this same doctor already started
      // is a harmless no-op — no audit row, no state change, no error. A
      // double click, a React StrictMode double-invoke, or a refresh landing
      // here again must not surface INVALID_TRANSITION for in_consultation ->
      // in_consultation.
      if (visit.status === "in_consultation") {
        return ok(withPatientInfo(visit));
      }
      if (!isValidTransition(visit.status, "in_consultation")) {
        return fail("INVALID_TRANSITION", `Cannot move visit from ${visit.status} to in_consultation.`);
      }
      mutateState((draft) => {
        const v = draft.visits.find((x) => x.id === visitId)!;
        v.status = "in_consultation";
      });
      const updated = getState().visits.find((v) => v.id === visitId)!;
      addAudit(caller, "visit_started", "visit", visitId);
      return ok(withPatientInfo(updated));
    });
  },

  async finishVisit(visitId, input) {
    return withCallerMutation((caller) => {
      if (caller.role !== "doctor") return forbidden<Visit>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      if (visit.doctorId !== caller.id) return forbidden<Visit>();
      if (!isValidTransition(visit.status, "prescribed")) {
        return fail("INVALID_TRANSITION", `Cannot move visit from ${visit.status} to prescribed.`);
      }
      const medicinesState = getState().medicines;
      mutateState((draft) => {
        const v = draft.visits.find((x) => x.id === visitId)!;
        v.vitals = input.vitals;
        v.symptomIds = input.symptomIds;
        v.diagnosisIds = input.diagnosisIds;
        v.testIds = input.testIds;
        v.medicines = input.medicines.map((m) => ({
          id: mockId("vm"),
          medicineId: m.medicineId,
          medicineName: m.medicineId ? medicinesState.find((med) => med.id === m.medicineId)?.name ?? "Unknown" : (m.customText ?? ""),
          customText: m.customText,
          quantity: m.quantity,
          isPack: m.isPack,
          instructions: m.instructions,
        }));
        v.status = "prescribed";
        v.prescribedAt = new Date().toISOString();
      });
      let updated = getState().visits.find((v) => v.id === visitId)!;
      syncChargesDraft(updated);
      updated = getState().visits.find((v) => v.id === visitId)!;
      addAudit(caller, "visit_finished", "visit", visitId);
      publishVisitEvent({ type: "visit_changed", visitId, recipients: { roles: ["receptionist"] } });
      return ok(withPatientInfo(updated));
    });
  },

  async updateConsultationFee(visitId, fee) {
    return withCallerMutation((caller) => {
      if (caller.role !== "receptionist" && caller.role !== "admin") return forbidden<Visit>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      // Addendum 7 correction A: narrower than the old "while not dispensed" rule —
      // once the visit is prescribed, the amount lives in the visit_charges consultation line instead.
      if (visit.status !== "waiting" && visit.status !== "in_consultation") {
        return fail("INVALID_TRANSITION", "The consultation fee can only be edited before the visit is finished. Edit the charges line instead.");
      }
      mutateState((draft) => {
        draft.visits.find((v) => v.id === visitId)!.consultationFee = fee;
      });
      const updated = getState().visits.find((v) => v.id === visitId)!;
      addAudit(caller, "visit_fee_updated", "visit", visitId, { fee });
      return ok(withPatientInfo(updated));
    });
  },

  async reopenVisit(visitId) {
    return withCallerMutation((caller) => {
      if (caller.role !== "doctor" && caller.role !== "admin") return forbidden<Visit>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      if (caller.role === "doctor" && visit.doctorId !== caller.id) return forbidden<Visit>();
      if (!canReopen(visit.status)) return fail("INVALID_TRANSITION", "Only prescribed visits can be reopened.");
      if (visit.chargesFinalizedAt) {
        return fail("CHARGES_LOCKED", "Reception has already finalized charges for this visit. Ask reception to reopen charges first.");
      }
      mutateState((draft) => {
        const v = draft.visits.find((x) => x.id === visitId)!;
        v.status = "in_consultation";
        v.prescribedAt = undefined;
      });
      const updated = getState().visits.find((v) => v.id === visitId)!;
      addAudit(caller, "visit_reopened", "visit", visitId);
      return ok(withPatientInfo(updated));
    });
  },

  async cancelVisit(visitId, reason) {
    return withCallerMutation((caller) => {
      if (!reason.trim()) return fail("VALIDATION_ERROR", "A reason is required.", { field: "reason" });
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      if (caller.role === "pharmacy") return forbidden<Visit>();
      if (caller.role === "doctor" && visit.doctorId !== caller.id) return forbidden<Visit>();
      if (!canCancel(visit.status)) return fail("INVALID_TRANSITION", "This visit cannot be cancelled.");
      if (visit.chargesFinalizedAt) {
        return fail("CHARGES_LOCKED", "Charges have already been finalized for this visit. Reopen charges first, then cancel.");
      }
      mutateState((draft) => {
        const v = draft.visits.find((x) => x.id === visitId)!;
        v.status = "cancelled";
        v.cancelledAt = new Date().toISOString();
        v.cancelReason = reason;
      });
      const updated = getState().visits.find((v) => v.id === visitId)!;
      addAudit(caller, "visit_cancelled", "visit", visitId, { reason });
      publishVisitEvent({ type: "visit_changed", visitId, recipients: { roles: ["receptionist"] } });
      return ok(withPatientInfo(updated));
    });
  },

  async reassignVisit(visitId, newDoctorId) {
    return withCallerMutation((caller) => {
      if (caller.role !== "receptionist" && caller.role !== "admin") return forbidden<Visit>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      if (visit.status !== "waiting") return fail("INVALID_TRANSITION", "Only waiting visits can be reassigned.");
      const newDoctor = getState().users.find((u) => u.id === newDoctorId && u.role === "doctor" && u.isActive);
      if (!newDoctor) return fail("VALIDATION_ERROR", "Selected doctor is not available.", { field: "newDoctorId" });

      const oldDoctorId = visit.doctorId;
      mutateState((draft) => {
        draft.visits.find((v) => v.id === visitId)!.doctorId = newDoctorId;
      });
      const updated = getState().visits.find((v) => v.id === visitId)!;
      addAudit(caller, "visit_reassigned", "visit", visitId, { from: oldDoctorId, to: newDoctorId });
      // Scoped exactly like Step 7 Realtime would behave: the old doctor is NOT notified.
      publishVisitEvent({ type: "visit_changed", visitId, recipients: { userIds: [newDoctorId], roles: ["receptionist"] } });
      return ok(withPatientInfo(updated));
    });
  },

  async autosaveVisitDraft(visitId, partial) {
    return withCallerMutation((caller) => {
      if (caller.role !== "doctor") return forbidden<Visit>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      if (visit.doctorId !== caller.id) return forbidden<Visit>();
      if (visit.status !== "in_consultation") return fail("INVALID_TRANSITION", "Visit is not in consultation.");
      const medicinesState = getState().medicines;
      mutateState((draft) => {
        const v = draft.visits.find((x) => x.id === visitId)!;
        if (partial.vitals) v.vitals = partial.vitals;
        if (partial.symptomIds) v.symptomIds = partial.symptomIds;
        if (partial.diagnosisIds) v.diagnosisIds = partial.diagnosisIds;
        if (partial.testIds) v.testIds = partial.testIds;
        if (partial.medicines) {
          v.medicines = partial.medicines.map((m) => ({
            id: mockId("vm"),
            medicineId: m.medicineId,
            medicineName: m.medicineId ? medicinesState.find((med) => med.id === m.medicineId)?.name ?? "Unknown" : (m.customText ?? ""),
            customText: m.customText,
            quantity: m.quantity,
            isPack: m.isPack,
            instructions: m.instructions,
          }));
        }
      });
      return ok(withPatientInfo(getState().visits.find((v) => v.id === visitId)!));
    });
  },

  // -------------------------------------------------------------------
  // Reception charges (Addendum 6/7/8)
  // -------------------------------------------------------------------
  async getChargesPendingVisits(pagination) {
    return withCaller((caller) => {
      if (caller.role !== "receptionist" && caller.role !== "admin") return forbidden<Paginated<Visit>>();
      const visits = getState()
        .visits.filter((v) => v.status === "prescribed" && !v.chargesFinalizedAt)
        .sort((a, b) => (a.prescribedAt ?? "").localeCompare(b.prescribedAt ?? ""));
      return ok(paginate(withPatientInfoMany(visits), pagination));
    });
  },

  async getVisitCharges(visitId) {
    return withCaller((caller) => {
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail<ChargesSummary>("NOT_FOUND", "Visit not found.");
      // Read split from write (Addendum 7, correction B): reception/admin always; doctor only own visits; pharmacy never.
      if (caller.role === "pharmacy") return forbidden<ChargesSummary>();
      if (caller.role === "doctor" && visit.doctorId !== caller.id) return forbidden<ChargesSummary>();
      return ok(chargesSummaryFor(visitId));
    });
  },

  async saveVisitCharges(visitId, lines) {
    return withCallerMutation((caller) => {
      if (caller.role !== "receptionist" && caller.role !== "admin") return forbidden<ChargesSummary>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      if (visit.status !== "prescribed") return fail("INVALID_TRANSITION", "Charges can only be edited while the visit is prescribed.");
      if (visit.chargesFinalizedAt) return fail("CHARGES_LOCKED", "Charges have already been finalized for this visit.");

      for (const line of lines) {
        if (!line.description.trim()) return fail("VALIDATION_ERROR", "Every charge line needs a description.", { field: "description" });
        if (line.amount !== undefined && line.amount < 0) return fail("VALIDATION_ERROR", "Amount cannot be negative.", { field: "amount" });
      }
      // consultation/test lines can never be deleted directly — only edited, or removed by the finishVisit sync.
      const existing = getState().visitCharges.filter((c) => c.visitId === visitId);
      const keptIds = new Set(lines.filter((l) => l.id).map((l) => l.id));
      for (const line of existing) {
        if (line.lineType !== "other") continue;
        if (!keptIds.has(line.id)) continue; // being removed below is fine for "other" lines
      }
      const removedNonOther = existing.filter((line) => line.lineType !== "other" && !keptIds.has(line.id));
      if (removedNonOther.length > 0) {
        return fail("VALIDATION_ERROR", "Consultation and test lines cannot be deleted, only edited.");
      }

      mutateState((draft) => {
        const current = draft.visitCharges.filter((c) => c.visitId === visitId);
        // Remove lines not present in the incoming set (only "other" lines are ever removable, checked above).
        for (const line of current) {
          if (!keptIds.has(line.id)) {
            const idx = draft.visitCharges.findIndex((c) => c.id === line.id);
            if (idx !== -1) draft.visitCharges.splice(idx, 1);
          }
        }
        lines.forEach((line, i) => {
          if (line.id) {
            const target = draft.visitCharges.find((c) => c.id === line.id);
            if (target) {
              target.description = line.description.trim();
              target.amount = line.amount;
              target.sortOrder = i;
              return;
            }
          }
          // New line — only "other" lines may be newly added via saveVisitCharges.
          draft.visitCharges.push({
            id: mockId("vc"),
            visitId,
            lineType: "other",
            description: line.description.trim(),
            amount: line.amount,
            testId: null,
            customText: null,
            sortOrder: i,
          });
        });
      });

      addAudit(caller, "charges_saved", "visit", visitId);
      publishVisitEvent({ type: "visit_changed", visitId, recipients: { roles: ["receptionist"] } });
      return ok(chargesSummaryFor(visitId));
    });
  },

  // Addendum 20, item 2: a re-finalize (receiptNumber already set) must NOT
  // write a fresh full due+payment pair — that would double-count whatever
  // was already recorded for this visit. Instead the ledger always reflects
  // the visit's CURRENT total exactly once: on re-finalize, compute the delta
  // between the revised total and the sum of 'due' already posted for this
  // visit. A higher total posts a 'due' for the delta only; a lower total
  // posts a 'writeoff' for the reduction, but only if the patient's
  // charges-scope balance covers it (otherwise reject and change nothing).
  // On re-finalize, amountReceived means the ADDITIONAL amount received now
  // (default = the full outstanding delta, never negative) — mirrors
  // finalize_charges in 0024_receivable_rpcs.sql exactly.
  async finalizeCharges(visitId, amountReceived) {
    return withCallerMutation((caller) => {
      if (caller.role !== "receptionist" && caller.role !== "admin") return forbidden<{ visit: Visit; charges: ChargesSummary }>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      if (visit.status !== "prescribed") return fail("INVALID_TRANSITION", "Only a prescribed visit's charges can be finalized.");

      // Idempotent: calling again with no reopen in between is a complete no-op (double-click-safe).
      if (visit.chargesFinalizedAt) {
        const charges = chargesSummaryFor(visitId);
        const pending = balanceFor("charges", { patientId: visit.patientId });
        return ok({ visit: withPatientInfo(visit), charges: { ...charges, amountReceived: charges.total - pending, pending } });
      }

      const lines = getState().visitCharges.filter((c) => c.visitId === visitId);
      const hasConsultation = lines.some((l) => l.lineType === "consultation");
      if (!hasConsultation) return fail("VALIDATION_ERROR", "The consultation line is missing.");
      const missingAmount = lines.find((l) => l.amount === undefined || l.amount === null);
      if (missingAmount) {
        return fail("VALIDATION_ERROR", "Every charge line needs an amount before finalizing.", { lineId: missingAmount.id });
      }

      const total = chargesSummaryFor(visitId).total;
      const isRefinalize = visit.receiptNumber !== undefined;
      // Addendum 20b, fix 1: net of this visit's OWN prior write-offs, not
      // just the sum of its 'due' rows — otherwise a re-finalize at an
      // already-reduced total recomputes the same negative delta again and
      // writes a second write-off for the same reduction. write_off_pending
      // (the admin-only RPC) deliberately never sets visitId, so it can
      // never leak into this visit-scoped figure.
      const visitEntries = getState().receivableEntries.filter((e) => e.scope === "charges" && e.visitId === visitId);
      const dueAlready = roundMoney(
        visitEntries.filter((e) => e.entryType === "due").reduce((sum, e) => sum + e.amount, 0) -
          visitEntries.filter((e) => e.entryType === "writeoff").reduce((sum, e) => sum + e.amount, 0)
      );

      let received: number;
      let delta: number;
      if (isRefinalize) {
        delta = roundMoney(total - dueAlready);
        if (delta < 0) {
          // Addendum 20b, fix 2: bounded by the LESSER of the patient's
          // overall charges balance and this visit's own unpaid amount
          // (this visit's net due minus this visit's own payments) — both
          // bounds are necessary since receive_pending_payment's mock
          // equivalent records payments with no visitId at all.
          const currentBalance = balanceFor("charges", { patientId: visit.patientId });
          const visitPayments = visitEntries.filter((e) => e.entryType === "payment").reduce((sum, e) => sum + e.amount, 0);
          const visitUnpaid = roundMoney(dueAlready - visitPayments);
          const allowedReduction = Math.min(currentBalance, visitUnpaid);
          if (allowedReduction < Math.abs(delta)) {
            return fail("VALIDATION_ERROR", "The revised total is lower than the amount already paid; ask the admin to handle the refund.");
          }
          received = 0;
        } else {
          received = amountReceived ?? delta;
          if (received < 0 || received > delta) {
            return fail("VALIDATION_ERROR", `Amount received must be between 0 and the outstanding delta (${delta}).`, { field: "amountReceived" });
          }
        }
      } else {
        received = amountReceived ?? total;
        if (received < 0 || received > total) {
          return fail("VALIDATION_ERROR", `Amount received must be between 0 and the total (${total}).`, { field: "amountReceived" });
        }
        delta = total;
      }

      let updatedVisit: StoredVisit | undefined;
      mutateState((draft) => {
        const v = draft.visits.find((x) => x.id === visitId)!;
        const isFirstFinalize = v.receiptNumber === undefined;
        if (isFirstFinalize) {
          v.receiptNumber = `R-${String(draft.receiptSequence).padStart(6, "0")}`;
          draft.receiptSequence += 1;
          v.receiptRevision = 1;
        } else {
          v.receiptRevision = (v.receiptRevision ?? 1) + 1;
        }
        v.chargesFinalizedAt = new Date().toISOString();
        v.chargesFinalizedBy = caller.id;
        updatedVisit = v;
      });

      if (isRefinalize && delta < 0) {
        pushReceivableEntry({ scope: "charges", patientId: visit.patientId, visitId, entryType: "writeoff", amount: Math.abs(delta), note: "charges revised", createdBy: caller.id });
      } else if (delta > 0) {
        pushReceivableEntry({ scope: "charges", patientId: visit.patientId, visitId, entryType: "due", amount: delta, createdBy: caller.id });
      }
      if (received > 0) {
        pushReceivableEntry({ scope: "charges", patientId: visit.patientId, visitId, entryType: "payment", amount: received, createdBy: caller.id });
      }

      const charges = chargesSummaryFor(visitId);
      const pending = balanceFor("charges", { patientId: visit.patientId });
      addAudit(caller, "charges_finalized", "visit", visitId, { revision: updatedVisit!.receiptRevision, previousTotal: total, total: charges.total, amountReceived: received, isRefinalize, delta, pending });
      publishVisitEvent({ type: "visit_changed", visitId, recipients: { roles: ["receptionist", "pharmacy"] } });
      return ok({ visit: withPatientInfo(updatedVisit!), charges: { ...charges, amountReceived: received, pending } });
    });
  },

  async reopenCharges(visitId, reason) {
    return withCallerMutation((caller) => {
      if (caller.role !== "receptionist" && caller.role !== "admin") return forbidden<{ visit: Visit; charges: ChargesSummary }>();
      if (!reason.trim()) return fail("VALIDATION_ERROR", "A reason is required.", { field: "reason" });
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      if (visit.status === "dispensed") {
        return fail("CHARGES_LOCKED", "Charges are immutable once the visit has been dispensed.");
      }
      if (!visit.chargesFinalizedAt) return fail("INVALID_TRANSITION", "Charges are not finalized.");

      const previousTotal = chargesSummaryFor(visitId).total;
      let updatedVisit: StoredVisit | undefined;
      mutateState((draft) => {
        const v = draft.visits.find((x) => x.id === visitId)!;
        // receiptNumber/receiptRevision are NOT cleared — the number is reused on the next finalize (Addendum 8, correction B).
        v.chargesFinalizedAt = undefined;
        v.chargesFinalizedBy = undefined;
        updatedVisit = v;
      });

      const charges = chargesSummaryFor(visitId);
      addAudit(caller, "charges_reopened", "visit", visitId, { reason, revision: updatedVisit!.receiptRevision, previousTotal });
      publishVisitEvent({ type: "visit_changed", visitId, recipients: { roles: ["receptionist"] } });
      return ok({ visit: withPatientInfo(updatedVisit!), charges });
    });
  },

  // -------------------------------------------------------------------
  // Pharmacy / inventory
  // -------------------------------------------------------------------
  async getPharmacyQueue() {
    return withCaller((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin") return forbidden<Visit[]>();
      // Pharmacy sees a visit as soon as the doctor finishes it — in parallel with
      // reception, not gated on reception having finalized charges first.
      const visits = getState().visits.filter((v) => v.status === "prescribed");
      const patientsById = new Map(getState().patients.map((p) => [p.id, p]));
      return ok(withPatientInfoMany(visits).map((v) => scopeVisitForRole(v, caller.role, patientsById.get(v.patientId)?.phone) as Visit));
    });
  },

  async dispenseVisit(visitId, lines, addedLines = [], discountPercent = 0, amountReceived, testLines = []) {
    return withCallerMutation((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin") return forbidden();
      if (discountPercent === null || discountPercent === undefined || Number.isNaN(discountPercent)) {
        return fail("VALIDATION_ERROR", "Discount percent is required.", { field: "discountPercent" });
      }
      if (discountPercent < 0 || discountPercent > 100) {
        return fail("VALIDATION_ERROR", "Discount must be between 0 and 100.", { field: "discountPercent" });
      }
      const maxDiscount = getState().settings.maxDiscountPercent;
      if (discountPercent > maxDiscount) {
        return fail("VALIDATION_ERROR", `Discount cannot exceed the configured maximum of ${maxDiscount}%.`, { field: "discountPercent", max: maxDiscount });
      }
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      if (visit.status !== "prescribed") return fail("INVALID_TRANSITION", "Visit is not ready to dispense.");
      // Pharmacy can dispense independently of reception's charges-finalize step
      // (the two happen in parallel once the doctor finishes the visit) — the
      // bill's consultationFee/grandTotal simply reflects whatever charges exist
      // at dispense time, same as it already does once charges are finalized.

      // Per-medicine entries to dispense, each tagged with its source and (for
      // prescribed lines) the originating visitMedicineId, so billItems can
      // record provenance without ever touching visit.medicines itself.
      interface DispenseEntry {
        medicineId: string;
        baseUnits: number;
        source: "prescribed" | "pharmacy_added";
      }
      const aggregated = new Map<string, DispenseEntry>();
      // Addendum 23, Phase 2, Stage 5.1/5.2: per-medicine price override, in
      // list price units (not per-base-unit) — same semantics as the 0036
      // migration's v_overrides: a medicine appearing with conflicting
      // unitPrice values across lines/addedLines fails safe to list price
      // (no override) rather than guessing which one should win.
      const overrides = new Map<string, number | "CONFLICT">();
      // Custom (non-inventory, medicineId === null) prescribed lines billed
      // with an explicit price as a 'service'-kind bill item — mirrors the
      // 0036 migration's handling instead of always rejecting as before.
      const customLines: { visitMedicineId: string; customText: string; price: number }[] = [];

      for (const line of lines) {
        const vm = visit.medicines.find((m) => m.id === line.visitMedicineId);
        if (!vm) return fail("VALIDATION_ERROR", "A line does not belong to this visit.", { visitMedicineId: line.visitMedicineId });
        if (!vm.medicineId) {
          if (line.price === undefined || line.price === null) continue; // unpriced custom line: silently excluded, same as before
          if (line.price <= 0 || Math.round(line.price * 100) !== line.price * 100) {
            return fail("VALIDATION_ERROR", "Custom medicine price must be a positive amount with at most 2 decimal places.", { visitMedicineId: line.visitMedicineId });
          }
          customLines.push({ visitMedicineId: line.visitMedicineId, customText: vm.customText ?? "", price: line.price });
          continue;
        }
        const medicine = getState().medicines.find((m) => m.id === vm.medicineId);
        if (!medicine) return fail("NOT_FOUND", "Medicine not found.");
        if (line.unitPrice !== undefined && line.unitPrice !== null) {
          if (line.unitPrice < 0 || Math.round(line.unitPrice * 100) !== line.unitPrice * 100 || line.unitPrice > medicine.pricePerUnit * 10) {
            return fail("VALIDATION_ERROR", `Price override for ${medicine.name} must be between 0 and 10x the list price.`, { medicineId: medicine.id });
          }
          const existingOverride = overrides.get(medicine.id);
          if (existingOverride !== undefined && existingOverride !== "CONFLICT" && existingOverride !== line.unitPrice) {
            overrides.set(medicine.id, "CONFLICT");
          } else if (existingOverride === undefined) {
            overrides.set(medicine.id, line.unitPrice);
          }
        }
        const baseUnits = packToBaseUnits(line.quantity, medicine.unitsPerPack, line.isPack);
        const existing = aggregated.get(medicine.id);
        aggregated.set(medicine.id, { medicineId: medicine.id, baseUnits: (existing?.baseUnits ?? 0) + baseUnits, source: "prescribed" });
      }

      // Pharmacy-added lines: medicines the doctor did not prescribe, chosen by
      // pharmacy at dispense time. Never written to visit.medicines/the
      // prescription record — tracked only as billItems with source "pharmacy_added".
      for (const added of addedLines) {
        const medicine = getState().medicines.find((m) => m.id === added.medicineId);
        if (!medicine) return fail("NOT_FOUND", "Medicine not found.", { medicineId: added.medicineId });
        if (!medicine.isActive) return fail("VALIDATION_ERROR", "Medicine is not active.", { medicineId: added.medicineId });
        if (added.unitPrice !== undefined && added.unitPrice !== null) {
          if (added.unitPrice < 0 || Math.round(added.unitPrice * 100) !== added.unitPrice * 100 || added.unitPrice > medicine.pricePerUnit * 10) {
            return fail("VALIDATION_ERROR", `Price override for ${medicine.name} must be between 0 and 10x the list price.`, { medicineId: medicine.id });
          }
          const existingOverride = overrides.get(medicine.id);
          if (existingOverride !== undefined && existingOverride !== "CONFLICT" && existingOverride !== added.unitPrice) {
            overrides.set(medicine.id, "CONFLICT");
          } else if (existingOverride === undefined) {
            overrides.set(medicine.id, added.unitPrice);
          }
        }
        const baseUnits = packToBaseUnits(added.quantity, medicine.unitsPerPack, added.isPack);
        const existing = aggregated.get(medicine.id);
        // A medicine already present via a prescribed line keeps "prescribed" provenance
        // even if pharmacy also added more of the same medicine — the quantities merge,
        // and provenance favors the richer (billable-by-the-doctor) origin for display.
        aggregated.set(medicine.id, {
          medicineId: medicine.id,
          baseUnits: (existing?.baseUnits ?? 0) + baseUnits,
          source: existing?.source ?? "pharmacy_added",
        });
      }

      const billableLines = visit.medicines.filter((m) => m.medicineId !== null);
      if (lines.length === 0 && addedLines.length === 0 && billableLines.length > 0) {
        return fail("VALIDATION_ERROR", "At least one medicine must be dispensed when billable lines exist.");
      }

      // Addendum 27/28: validate test lines — mirrors dispense_visit's SQL
      // exactly (duplicate check, prescribed-or-added check, 10x override
      // bound, skip-when-unpriced). Reads visit.testIds/tests the same way
      // the SQL function reads visit_tests/tests from inside its own
      // SECURITY DEFINER body — this mock adapter has no RLS to bypass, but
      // keeps the same validation semantics for parity.
      const testsState = getState().tests;
      const seenTestIds = new Set<string>();
      const billedTests: { testId: string; testName: string; listPrice: number | null; chargedPrice: number; source: "prescribed" | "pharmacy_added" }[] = [];
      const testsNotBilled: { testId: string; testName: string }[] = [];
      const testsAdded: { testId: string; testName: string; chargedPrice: number }[] = [];
      const testOverrides: { testId: string; testName: string; listPrice: number | null; chargedPrice: number }[] = [];
      for (const testLine of testLines) {
        if (seenTestIds.has(testLine.testId)) {
          return fail("VALIDATION_ERROR", `Duplicate test line for test ${testLine.testId}.`, { testId: testLine.testId });
        }
        seenTestIds.add(testLine.testId);
        const isPrescribed = visit.testIds.includes(testLine.testId);
        let test = testsState.find((t) => t.id === testLine.testId);
        let source: "prescribed" | "pharmacy_added";
        if (isPrescribed) {
          source = "prescribed";
        } else {
          if (!testLine.added) {
            return fail("VALIDATION_ERROR", `Test ${testLine.testId} is not prescribed for this visit and was not added by pharmacy.`, { testId: testLine.testId });
          }
          test = testsState.find((t) => t.id === testLine.testId && t.isActive);
          if (!test) {
            return fail("VALIDATION_ERROR", `Test ${testLine.testId} is not prescribed for this visit, or is not an active test.`, { testId: testLine.testId });
          }
          source = "pharmacy_added";
        }
        const testName = test?.name ?? "Unknown test";
        const listPrice = test?.pricePerTest ?? null;
        const hasOverride = testLine.unitPrice !== undefined && testLine.unitPrice !== null;
        if (hasOverride) {
          if (testLine.unitPrice! < 0 || Math.round(testLine.unitPrice! * 100) !== testLine.unitPrice! * 100) {
            return fail("VALIDATION_ERROR", "Test unit price must be a non-negative number with at most 2 decimals.", { testId: testLine.testId });
          }
          if (listPrice !== null && listPrice > 0 && testLine.unitPrice! > listPrice * 10) {
            return fail("VALIDATION_ERROR", `Unit price (${testLine.unitPrice}) cannot exceed 10x the list price (${listPrice}) for ${testName}.`, { testId: testLine.testId });
          }
        }
        const effectivePrice = hasOverride ? testLine.unitPrice! : listPrice;
        if (effectivePrice === null) {
          testsNotBilled.push({ testId: testLine.testId, testName });
          continue;
        }
        billedTests.push({ testId: testLine.testId, testName, listPrice, chargedPrice: effectivePrice, source });
        if (source === "pharmacy_added") {
          testsAdded.push({ testId: testLine.testId, testName, chargedPrice: effectivePrice });
        }
        if (hasOverride && effectivePrice !== listPrice) {
          testOverrides.push({ testId: testLine.testId, testName, listPrice, chargedPrice: effectivePrice });
        }
      }
      const testsTotal = sumTotals(billedTests.map((t) => t.chargedPrice));
      const testsRemoved = visit.testIds
        .filter((testId) => !seenTestIds.has(testId))
        .map((testId) => ({ testId, testName: testsState.find((t) => t.id === testId)?.name ?? "Unknown test" }));

      // Check stock sufficiency (ascending medicine id order, same as the real lock ordering would use).
      const medicineIdsSorted = Array.from(aggregated.keys()).sort();
      for (const medId of medicineIdsSorted) {
        const medicine = getState().medicines.find((m) => m.id === medId)!;
        const needed = aggregated.get(medId)!.baseUnits;
        if (medicine.stockOnHand < needed) {
          return fail("INSUFFICIENT_STOCK", `Insufficient stock for ${medicine.name}.`, {
            medicineId: medicine.id,
            medicineName: medicine.name,
            available: medicine.stockOnHand,
            requested: needed,
          });
        }
      }

      // Addendum 7 correction A: the consultation amount after Finish lives in the charges
      // lines, not visit.consultationFee — the bill's "consultation" figure is the charges total.
      const chargesTotal = chargesSummaryFor(visitId).total;

      let bill: Bill | undefined;
      let createdBillItems: BillItem[] = [];
      let validationError: Result<unknown> | undefined;
      let received = 0;
      const appliedOverrides: { medicineId: string; medicineName: string; listPrice: number; chargedPrice: number }[] = [];
      mutateState((draft) => {
        const v = draft.visits.find((x) => x.id === visitId)!;
        const lineTotals: number[] = [];
        const items: BillItem[] = [];
        for (const medId of medicineIdsSorted) {
          const medicine = draft.medicines.find((m) => m.id === medId)!;
          const entry = aggregated.get(medId)!;
          const override = overrides.get(medId);
          const effectivePrice = typeof override === "number" ? override : medicine.pricePerUnit;
          if (typeof override === "number") {
            appliedOverrides.push({ medicineId: medicine.id, medicineName: medicine.name, listPrice: medicine.pricePerUnit, chargedPrice: effectivePrice });
          }
          const total = lineTotal(entry.baseUnits, effectivePrice);
          lineTotals.push(total);
          items.push({
            id: mockId("billitem"),
            billId: "", // filled in below once the bill id is known
            medicineId: medicine.id,
            medicineName: medicine.name,
            quantity: entry.baseUnits,
            isPack: false, // billItems record base units — the pack/unit choice at entry time doesn't change what was actually dispensed
            pricePerUnit: effectivePrice,
            lineTotal: total,
            source: entry.source,
            kind: "stock",
            lineName: medicine.name,
            displayName: medicine.name,
          });
        }
        for (const custom of customLines) {
          const total = roundMoney(custom.price);
          lineTotals.push(total);
          items.push({
            id: mockId("billitem"),
            billId: "",
            medicineId: null,
            medicineName: custom.customText,
            quantity: 1,
            isPack: false,
            pricePerUnit: custom.price,
            lineTotal: total,
            source: "prescribed",
            kind: "service",
            lineName: custom.customText,
            displayName: custom.customText,
          });
        }
        // Addendum 27/28: one bill_items row per billed test (never for a
        // skipped, unpriced one — those produce no row at all), source
        // 'prescribed' or 'pharmacy_added' per test.
        for (const test of billedTests) {
          const total = roundMoney(test.chargedPrice);
          lineTotals.push(total);
          items.push({
            id: mockId("billitem"),
            billId: "",
            medicineId: null,
            medicineName: test.testName,
            quantity: 1,
            isPack: false,
            pricePerUnit: test.chargedPrice,
            lineTotal: total,
            source: test.source,
            kind: "test",
            lineName: test.testName,
            displayName: test.testName,
          });
        }
        const medicineSubtotal = sumTotals(lineTotals);
        const discountAmount = roundMoney(medicineSubtotal * (discountPercent / 100));
        const medicineTotal = roundMoney(medicineSubtotal - discountAmount);

        // Addendum 17, A2b: default (undefined) = full medicine total after discount.
        received = amountReceived ?? medicineTotal;
        if (received < 0 || received > medicineTotal) {
          validationError = fail("VALIDATION_ERROR", `Amount received must be between 0 and the medicine total (${medicineTotal}).`, { field: "amountReceived" });
          return;
        }

        for (const medId of medicineIdsSorted) {
          const medicine = draft.medicines.find((m) => m.id === medId)!;
          const entry = aggregated.get(medId)!;
          medicine.stockOnHand -= entry.baseUnits;
          draft.stockMovements.push({
            id: mockId("stockmv"),
            medicineId: medicine.id,
            movementType: "sale",
            quantity: -entry.baseUnits,
            createdAt: new Date().toISOString(),
          });
        }

        const grandTotal = sumTotals([chargesTotal, medicineTotal]);
        bill = {
          id: mockId("bill"),
          billNumber: draft.billSequence,
          visitId,
          consultationFee: chargesTotal,
          medicineSubtotal,
          discountPercent,
          discountAmount,
          medicineTotal,
          grandTotal,
          createdAt: new Date().toISOString(),
          amountReceived: received,
          pending: medicineTotal - received,
        };
        draft.billSequence += 1;
        draft.bills.push(bill);
        createdBillItems = items.map((item) => ({ ...item, billId: bill!.id }));
        draft.billItems.push(...createdBillItems);
        v.status = "dispensed";
        v.dispensedAt = new Date().toISOString();
      });
      if (validationError) return validationError as Result<{ visit: Visit; bill: Bill; billItems: BillItem[] }>;

      const updatedVisit = getState().visits.find((v) => v.id === visitId)!;
      if (bill!.medicineTotal > 0) {
        pushReceivableEntry({ scope: "medicine", patientId: updatedVisit.patientId, visitId, billId: bill!.id, entryType: "due", amount: bill!.medicineTotal, createdBy: caller.id });
      }
      if (received > 0) {
        pushReceivableEntry({ scope: "medicine", patientId: updatedVisit.patientId, visitId, billId: bill!.id, entryType: "payment", amount: received, createdBy: caller.id });
      }
      addAudit(caller, "visit_dispensed", "visit", visitId, {
        billId: bill!.id,
        medicineSubtotal: bill!.medicineSubtotal,
        discountPercent: bill!.discountPercent,
        discountAmount: bill!.discountAmount,
        medicineTotal: bill!.medicineTotal,
        amountReceived: received,
        pending: bill!.medicineTotal - received,
        // Addendum 27/28.
        testsBilledCount: billedTests.length,
        testsTotal,
        testsNotBilled,
        testsAdded,
        testsRemoved,
      });
      const pharmacyAdded = createdBillItems.filter((i) => i.source === "pharmacy_added");
      if (pharmacyAdded.length > 0) {
        addAudit(caller, "pharmacy_medicines_added", "visit", visitId, {
          billId: bill!.id,
          medicines: pharmacyAdded.map((i) => ({ medicineId: i.medicineId, medicineName: i.medicineName, quantity: i.quantity })),
        });
      }
      // Addendum 27: a charged test price that differs from list price
      // appends to the SAME dispense_price_override audit action medicines
      // already use, not a new action string.
      const allOverrides = [...appliedOverrides, ...testOverrides];
      if (allOverrides.length > 0) {
        addAudit(caller, "dispense_price_override", "visit", visitId, {
          billId: bill!.id,
          overrides: allOverrides,
        });
      }
      // WhatsApp follow-up reminders: BOTH measured from the same anchor,
      // dispensedAt — reminder 1 at +1h, reminder 2 at +24h (not stacked
      // on top of reminder 1). In the mock these are just rows; nothing
      // actually sends them here — a real scheduler (Supabase pg_cron +
      // Edge Function) is what fires sends in the real system.
      if (getState().settings.whatsappRemindersEnabled) {
        const dispensedAt = new Date(updatedVisit.dispensedAt!);
        mutateState((draft) => {
          draft.whatsappReminders.push(
            {
              id: mockId("wa"),
              visitId,
              patientId: updatedVisit.patientId,
              kind: "1h",
              status: "pending",
              scheduledFor: new Date(dispensedAt.getTime() + 60 * 60 * 1000).toISOString(),
            },
            {
              id: mockId("wa"),
              visitId,
              patientId: updatedVisit.patientId,
              kind: "24h",
              status: "pending",
              scheduledFor: new Date(dispensedAt.getTime() + 24 * 60 * 60 * 1000).toISOString(),
            },
          );
        });
      }
      publishVisitEvent({ type: "visit_changed", visitId, recipients: { roles: ["receptionist"] } });
      const patientPhone = getState().patients.find((p) => p.id === updatedVisit.patientId)?.phone;
      return ok({ visit: { ...withPatientInfo(updatedVisit), patientPhone }, bill: bill!, billItems: createdBillItems });
    });
  },

  async getBillItems(billId) {
    return withCaller((caller) => {
      if (caller.role === "pharmacy" || caller.role === "receptionist" || caller.role === "admin") {
        return ok(getState().billItems.filter((i) => i.billId === billId).map((i) => ({ ...i, displayName: i.lineName })));
      }
      return forbidden<BillItem[]>();
    });
  },

  async getPharmacyVisitTests(visitId) {
    return withCaller((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin") return forbidden<PharmacyVisitTestLine[]>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit || (visit.status !== "prescribed" && visit.status !== "dispensed")) {
        return fail<PharmacyVisitTestLine[]>("NOT_FOUND", "Visit not found.");
      }
      const testsState = getState().tests;
      const lines: PharmacyVisitTestLine[] = visit.testIds
        .map((testId) => {
          const test = testsState.find((t) => t.id === testId);
          if (!test) return null;
          return { testId: test.id, testName: test.name, listPrice: test.pricePerTest ?? null };
        })
        .filter((l): l is PharmacyVisitTestLine => l !== null)
        .sort((a, b) => a.testName.localeCompare(b.testName));
      return ok(lines);
    });
  },

  async searchMedicines(query, pagination) {
    return withCaller((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin" && caller.role !== "doctor") return forbidden<Paginated<Medicine>>();
      const q = query.trim().toLowerCase();
      const matches = getState().medicines.filter((m) => m.isActive && (!q || m.name.toLowerCase().includes(q) || m.code.toLowerCase().includes(q)));
      return ok(paginate(matches, pagination));
    });
  },

  async stockIn(medicineId, quantity, isPack, pricePerUnit) {
    return withCallerMutation((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin") return forbidden<Medicine>();
      const medicine = getState().medicines.find((m) => m.id === medicineId);
      if (!medicine) return fail("NOT_FOUND", "Medicine not found.");
      if (quantity <= 0) return fail("VALIDATION_ERROR", "Quantity must be positive.", { field: "quantity" });
      if (pricePerUnit <= 0) return fail("VALIDATION_ERROR", "Price must be positive.", { field: "pricePerUnit" });
      const baseUnits = packToBaseUnits(quantity, medicine.unitsPerPack, isPack);
      mutateState((draft) => {
        const m = draft.medicines.find((x) => x.id === medicineId)!;
        m.stockOnHand += baseUnits;
        m.pricePerUnit = pricePerUnit; // price changes only via stock-in, never at sale time or via list edit
        draft.stockMovements.push({ id: mockId("stockmv"), medicineId, movementType: "stock_in", quantity: baseUnits, createdAt: new Date().toISOString() });
      });
      const updated = getState().medicines.find((m) => m.id === medicineId)!;
      addAudit(caller, "stock_in", "medicine", medicineId, { baseUnits, pricePerUnit });
      return ok(updated);
    });
  },

  async adjustStock(medicineId, deltaBaseUnits, reason) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<Medicine>();
      if (!reason.trim()) return fail("VALIDATION_ERROR", "A reason is required.", { field: "reason" });
      // Ledger CHECK pinned by type (Addendum 7, correction D): adjustment quantity must be nonzero (either sign).
      if (deltaBaseUnits === 0) return fail("VALIDATION_ERROR", "Adjustment quantity cannot be zero.", { field: "deltaBaseUnits" });
      const medicine = getState().medicines.find((m) => m.id === medicineId);
      if (!medicine) return fail("NOT_FOUND", "Medicine not found.");
      const newStock = medicine.stockOnHand + deltaBaseUnits;
      if (newStock < 0) return fail("VALIDATION_ERROR", "Stock cannot go below zero.", { field: "deltaBaseUnits" });
      mutateState((draft) => {
        draft.medicines.find((m) => m.id === medicineId)!.stockOnHand = newStock;
        draft.stockMovements.push({ id: mockId("stockmv"), medicineId, movementType: "adjustment", quantity: deltaBaseUnits, reason, createdAt: new Date().toISOString() });
      });
      const updated = getState().medicines.find((m) => m.id === medicineId)!;
      addAudit(caller, "stock_adjusted", "medicine", medicineId, { deltaBaseUnits, reason });
      return ok(updated);
    });
  },

  // -------------------------------------------------------------------
  // Lists
  // -------------------------------------------------------------------
  async getSymptoms() {
    // A fresh array copy, not the live state.symptoms reference — otherwise
    // a later mutateState push/splice silently resizes an array a consumer
    // already holds as React state, breaking useContractQuery's reference
    // equality check and skipping the re-render.
    return withCaller(() => ok([...getState().symptoms]));
  },
  async getDiagnoses() {
    return withCaller(() => ok([...getState().diagnoses]));
  },
  async getTests() {
    return withCaller(() => ok([...getState().tests]));
  },
  async getTestsForOrdering() {
    // Addendum 27: matches the real network-shape fix — pricePerTest is
    // actually absent from the returned objects, not merely omitted by a type.
    return withCaller(() => ok(getState().tests.map(({ id, code, name, isActive }) => ({ id, code, name, isActive }))));
  },
  async getMedicinesList(pagination) {
    return withCaller(() => ok(paginate(getState().medicines, pagination)));
  },

  async createMedicine(input) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<Medicine>();
      if (!input.name.trim()) return fail("VALIDATION_ERROR", "Name is required.", { field: "name" });
      if (input.unitsPerPack <= 0) return fail("VALIDATION_ERROR", "Units per pack must be positive.", { field: "unitsPerPack" });
      if (input.pricePerUnit <= 0) return fail("VALIDATION_ERROR", "Price must be positive.", { field: "pricePerUnit" });
      let created: Medicine | undefined;
      mutateState((draft) => {
        const code = `MED${String(draft.medicines.length + 1).padStart(3, "0")}`;
        created = {
          id: mockId("medicine"),
          code,
          name: input.name.trim(),
          company: input.company,
          unitsPerPack: input.unitsPerPack,
          pricePerUnit: input.pricePerUnit,
          stockOnHand: 0,
          isActive: true,
        };
        draft.medicines.push(created);
      });
      addAudit(caller, "medicine_created", "medicine", created!.id, { name: input.name });
      return ok(created!);
    });
  },

  async addListItem(listType, name, pricePerTest) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<ListItem>();
      if (!name.trim()) return fail("VALIDATION_ERROR", "Name is required.", { field: "name" });
      if (listType === "medicine") return forbidden<ListItem>(); // medicines are managed via stockIn/create flow, not generic list add
      if (pricePerTest != null && pricePerTest < 0) return fail("VALIDATION_ERROR", "Price cannot be negative.", { field: "pricePerTest" });

      const prefix = listType === "symptom" ? "SYM" : listType === "diagnosis" ? "DX" : "TEST";
      let created: ListItem | undefined;
      mutateState((draft) => {
        const key = listType === "symptom" ? "symptoms" : listType === "diagnosis" ? "diagnoses" : "tests";
        const list = draft[key as "symptoms" | "diagnoses" | "tests"];
        const code = `${prefix}${String(list.length + 1).padStart(4, "0")}`;
        created = { id: mockId(listType), code, name: name.trim(), isActive: true, ...(listType === "test" ? { pricePerTest: pricePerTest ?? null } : {}) };
        list.push(created);
      });
      addAudit(caller, "list_item_added", listType, created!.id, { name });
      return ok(created!);
    });
  },

  async renameListItem(listType, id, name) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<ListItem>();
      if (!name.trim()) return fail("VALIDATION_ERROR", "Name is required.", { field: "name" });
      let updated: ListItem | undefined;
      mutateState((draft) => {
        const key = listType === "symptom" ? "symptoms" : listType === "diagnosis" ? "diagnoses" : listType === "test" ? "tests" : "medicines";
        const list = draft[key as "symptoms" | "diagnoses" | "tests" | "medicines"] as Array<{ id: string; name: string }>;
        const item = list.find((x) => x.id === id);
        if (item) {
          item.name = name.trim();
          updated = item as ListItem;
        }
      });
      if (!updated) return fail("NOT_FOUND", "Item not found.");
      addAudit(caller, "list_item_renamed", listType, id, { name });
      return ok(updated);
    });
  },

  async updateTestPrice(id, pricePerTest) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<ListItem>();
      if (pricePerTest != null && pricePerTest < 0) return fail("VALIDATION_ERROR", "Price cannot be negative.", { field: "pricePerTest" });
      let updated: ListItem | undefined;
      mutateState((draft) => {
        const item = draft.tests.find((t) => t.id === id);
        if (item) {
          item.pricePerTest = pricePerTest;
          updated = item;
        }
      });
      if (!updated) return fail("NOT_FOUND", "Test not found.");
      addAudit(caller, "test_price_updated", "test", id, { pricePerTest });
      return ok(updated);
    });
  },

  async deactivateListItem(listType, id) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<void>();
      let found = false;
      mutateState((draft) => {
        const key = listType === "symptom" ? "symptoms" : listType === "diagnosis" ? "diagnoses" : listType === "test" ? "tests" : "medicines";
        const list = draft[key as "symptoms" | "diagnoses" | "tests" | "medicines"] as Array<{ id: string; isActive: boolean }>;
        const item = list.find((x) => x.id === id);
        if (item) {
          item.isActive = false;
          found = true;
        }
      });
      if (!found) return fail("NOT_FOUND", "Item not found.");
      addAudit(caller, "list_item_deactivated", listType, id);
      return ok(undefined);
    });
  },

  async updateMedicinePackSizes(rows) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<{ updated: Array<{ code: string; name: string }>; rejected: Array<{ code: string; reason: string }> }>();
      if (rows.length === 0) return fail("VALIDATION_ERROR", "No rows to apply.");
      if (rows.length > 2000) return fail("VALIDATION_ERROR", "Too many rows (max 2000).");

      const seenCodes = new Set<string>();
      for (const row of rows) {
        if (seenCodes.has(row.code)) return fail("VALIDATION_ERROR", `Duplicate code in file: ${row.code}`);
        seenCodes.add(row.code);
        if (row.unitsPerPack !== undefined && (!Number.isInteger(row.unitsPerPack) || row.unitsPerPack < 1)) {
          return fail("VALIDATION_ERROR", `Invalid units_per_pack for ${row.code}: must be an integer ≥ 1.`);
        }
        if (row.pricePerUnit !== undefined) {
          if (row.pricePerUnit < 0) return fail("VALIDATION_ERROR", `Invalid price_per_unit for ${row.code}: must be ≥ 0.`);
          if (Math.round(row.pricePerUnit * 100) !== row.pricePerUnit * 100) {
            return fail("VALIDATION_ERROR", `Invalid price_per_unit for ${row.code}: at most 2 decimal places.`);
          }
        }
      }

      const updated: Array<{ code: string; name: string }> = [];
      const rejected: Array<{ code: string; reason: string }> = [];
      mutateState((draft) => {
        for (const row of rows) {
          const med = draft.medicines.find((m) => m.code === row.code);
          if (!med) {
            rejected.push({ code: row.code, reason: "Unknown code — medicines are never created by this tool." });
            continue;
          }
          if (row.unitsPerPack !== undefined) med.unitsPerPack = row.unitsPerPack;
          if (row.pricePerUnit !== undefined) med.pricePerUnit = row.pricePerUnit;
          updated.push({ code: med.code, name: med.name });
        }
      });

      addAudit(caller, "medicine_pack_sizes_updated", "medicine", "batch", { count: updated.length, rejected: rejected.length });
      for (const u of updated) {
        const med = getState().medicines.find((m) => m.code === u.code);
        if (med) addAudit(caller, "medicine_repriced", "medicine", med.id, { code: u.code });
      }
      return ok({ updated, rejected });
    });
  },

  async importTests(rows) {
    type ImportTestsRow = { outcome: "inserted" | "price_changed" | "unchanged"; code: string; name: string; oldPrice: number | null; newPrice: number | null };
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<ImportTestsRow[]>();
      if (rows.length === 0) return fail("VALIDATION_ERROR", "No rows to apply.");
      if (rows.length > 2000) return fail("VALIDATION_ERROR", "Too many rows (max 2000).");

      const seenCodes = new Set<string>();
      const seenNames = new Set<string>();
      for (const row of rows) {
        if (!row.name.trim()) return fail("VALIDATION_ERROR", "A row is missing its name.");
        if (row.code) {
          if (seenCodes.has(row.code)) return fail("VALIDATION_ERROR", `Duplicate code in file: ${row.code}`);
          seenCodes.add(row.code);
        } else {
          const key = row.name.trim().toLowerCase();
          if (seenNames.has(key)) return fail("VALIDATION_ERROR", `Duplicate name in file: ${row.name}`);
          seenNames.add(key);
        }
        if (row.pricePerTest !== undefined) {
          if (row.pricePerTest < 0) return fail("VALIDATION_ERROR", `Invalid price for ${row.name}: must be >= 0.`);
          if (Math.round(row.pricePerTest * 100) !== row.pricePerTest * 100) {
            return fail("VALIDATION_ERROR", `Invalid price for ${row.name}: at most 2 decimal places.`);
          }
        }
      }

      const results: ImportTestsRow[] = [];
      mutateState((draft) => {
        for (const row of rows) {
          const name = row.name.trim();
          const existing = row.code ? draft.tests.find((t) => t.code === row.code) : draft.tests.find((t) => t.name.toLowerCase() === name.toLowerCase());

          if (!existing) {
            const code = row.code || `TEST${String(draft.tests.length + 1).padStart(4, "0")}`;
            const created = { id: mockId("test"), code, name, isActive: true, pricePerTest: row.pricePerTest ?? null };
            draft.tests.push(created);
            addAudit(caller, "list_item_added", "test", created.id, { name, via: "csv_import" });
            results.push({ outcome: "inserted", code, name, oldPrice: null, newPrice: row.pricePerTest ?? null });
          } else if (row.pricePerTest !== undefined && row.pricePerTest !== existing.pricePerTest) {
            const oldPrice = existing.pricePerTest ?? null;
            existing.pricePerTest = row.pricePerTest;
            addAudit(caller, "test_price_changed", "test", existing.id, { oldPrice, newPrice: row.pricePerTest, via: "csv_import" });
            results.push({ outcome: "price_changed", code: existing.code, name: existing.name, oldPrice, newPrice: row.pricePerTest });
          } else {
            results.push({ outcome: "unchanged", code: existing.code, name: existing.name, oldPrice: existing.pricePerTest ?? null, newPrice: existing.pricePerTest ?? null });
          }
        }
      });

      addAudit(caller, "tests_imported", "test", "batch", { rowCount: rows.length });
      return ok(results);
    });
  },

  // -------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------
  async getSettings() {
    return withCaller(() => ok(getState().settings));
  },

  async updateSettings(input) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<AppSettings>();
      if (input.maxDiscountPercent !== undefined && (input.maxDiscountPercent < 0 || input.maxDiscountPercent > 100)) {
        return fail("VALIDATION_ERROR", "Max discount percent must be between 0 and 100.", { field: "maxDiscountPercent" });
      }
      mutateState((draft) => {
        Object.assign(draft.settings, input);
      });
      addAudit(caller, "settings_updated", "settings", "singleton", input);
      return ok(getState().settings);
    });
  },

  // -------------------------------------------------------------------
  // Admin: users
  // -------------------------------------------------------------------
  async getUsers(pagination) {
    return withCaller((caller) => {
      if (caller.role !== "admin") return forbidden<Paginated<UserProfile>>();
      return ok(paginate(getState().users, pagination));
    });
  },

  async getActiveDoctors() {
    return withCaller((caller) => {
      // Addendum 23, Stage 1.1: the mock previously forbade a doctor caller
      // here, the opposite of the real list_doctors() RPC (admin/
      // receptionist/doctor all allowed, matching docs/ROLE_ACCESS_MATRIX.md) —
      // this was never caught because the contract test suite only ever
      // exercised the mock's own hand-coded rule, not real RLS.
      if (caller.role !== "receptionist" && caller.role !== "admin" && caller.role !== "doctor") return forbidden();
      const doctors = getState()
        .users.filter((u) => u.role === "doctor" && u.isActive)
        .map((u) => ({ id: u.id, fullName: u.fullName, designation: u.designation }));
      return ok(doctors);
    });
  },

  async getAllDoctors() {
    return withCaller((caller) => {
      if (caller.role !== "receptionist" && caller.role !== "admin" && caller.role !== "doctor") return forbidden();
      const doctors = getState()
        .users.filter((u) => u.role === "doctor")
        .map((u) => ({ id: u.id, fullName: u.fullName, designation: u.designation, isActive: u.isActive }));
      return ok(doctors);
    });
  },

  async createUser(input) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<UserProfile>();
      const username = input.username.trim().toLowerCase();
      if (!username) return fail("VALIDATION_ERROR", "Username is required.", { field: "username" });
      if (getState().users.some((u) => u.username.toLowerCase() === username)) {
        return fail("VALIDATION_ERROR", "Username already taken.", { field: "username" });
      }
      let created: UserProfile | undefined;
      mutateState((draft) => {
        created = {
          id: mockId("user"),
          username,
          fullName: input.fullName.trim(),
          role: input.role,
          designation: input.designation,
          isActive: true,
          createdAt: new Date().toISOString(),
        };
        draft.users.push(created);
        draft.passwords[created.id] = input.password;
      });
      addAudit(caller, "user_created", "user", created!.id, { role: input.role });
      return ok(created!);
    });
  },

  async deactivateUser(userId) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<void>();
      mutateState((draft) => {
        const u = draft.users.find((x) => x.id === userId);
        if (u) u.isActive = false;
      });
      addAudit(caller, "user_deactivated", "user", userId);
      return ok(undefined);
    });
  },

  async reactivateUser(userId) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<void>();
      mutateState((draft) => {
        const u = draft.users.find((x) => x.id === userId);
        if (u) u.isActive = true;
      });
      addAudit(caller, "user_reactivated", "user", userId);
      return ok(undefined);
    });
  },

  async resetUserPassword(userId, newPassword) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<void>();
      if (!newPassword.trim()) return fail("VALIDATION_ERROR", "Password is required.", { field: "newPassword" });
      mutateState((draft) => {
        draft.passwords[userId] = newPassword;
      });
      addAudit(caller, "user_password_reset", "user", userId);
      return ok(undefined);
    });
  },

  async changeUserRole(userId, role) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<UserProfile>();
      let updated: UserProfile | undefined;
      mutateState((draft) => {
        const u = draft.users.find((x) => x.id === userId);
        if (u) {
          u.role = role;
          updated = u;
        }
      });
      if (!updated) return fail("NOT_FOUND", "User not found.");
      addAudit(caller, "user_role_changed", "user", userId, { role });
      return ok(updated);
    });
  },

  // -------------------------------------------------------------------
  // Admin: visits + audit
  // -------------------------------------------------------------------
  async getAllVisits(filters, pagination) {
    return withCaller((caller) => {
      if (caller.role !== "admin") return forbidden<Paginated<Visit>>();
      let visits = getState().visits;
      if (filters.fromDate) visits = visits.filter((v) => v.createdAt >= filters.fromDate!);
      if (filters.toDate) visits = visits.filter((v) => v.createdAt <= filters.toDate!);
      visits = [...visits].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return ok(paginate(withPatientInfoMany(visits), pagination));
    });
  },

  async getAuditLog(filters, pagination) {
    return withCaller((caller) => {
      if (caller.role !== "admin") return forbidden<Paginated<AuditLogRow>>();
      let rows = getState().auditLog;
      if (filters.fromDate) rows = rows.filter((r) => r.createdAt >= filters.fromDate!);
      if (filters.toDate) rows = rows.filter((r) => r.createdAt <= filters.toDate!);
      if (filters.actorId) rows = rows.filter((r) => r.actorId === filters.actorId);
      return ok(paginate(rows.slice(0, 200), pagination));
    });
  },

  // Addendum 23, Phase 2, Stage 6: readable audit log — mirrors
  // list_audit_log_readable's entity_description CASE mapping exactly
  // (same entity_type literals, same fallback `entityType entityId` shape).
  async listAuditLogReadable(filters = {}, limit = 200) {
    return withCaller((caller) => {
      if (caller.role !== "admin") return forbidden<AuditLogReadableRow[]>();
      if (limit < 1 || limit > 200) return fail("VALIDATION_ERROR", "Limit must be between 1 and 200.", { field: "limit" });
      let rows = getState().auditLog;
      if (filters.fromDate) rows = rows.filter((r) => r.createdAt >= filters.fromDate!);
      if (filters.toDate) rows = rows.filter((r) => r.createdAt < filters.toDate!);
      if (filters.actorId) rows = rows.filter((r) => r.actorId === filters.actorId);
      if (filters.action) rows = rows.filter((r) => r.action === filters.action);
      const state = getState();
      const describe = (row: AuditLogRow): string => {
        switch (row.entityType) {
          case "visit": {
            const visit = state.visits.find((v) => v.id === row.entityId);
            const patient = visit ? state.patients.find((p) => p.id === visit.patientId) : undefined;
            return patient ? `Visit — ${patient.fullName} (${patient.patientCode})` : `Visit ${row.entityId}`;
          }
          case "patient": {
            const patient = state.patients.find((p) => p.id === row.entityId);
            return patient ? `Patient — ${patient.fullName} (${patient.patientCode})` : `Patient ${row.entityId}`;
          }
          case "bill": {
            const bill = state.walkinBills.find((b) => b.id === row.entityId);
            return bill ? `Walk-in bill ${bill.walkinBillCode}` : `Bill ${row.entityId}`;
          }
          case "medicine": {
            const medicine = state.medicines.find((m) => m.id === row.entityId);
            return medicine ? `Medicine — ${medicine.name} (${medicine.code})` : `Medicine ${row.entityId}`;
          }
          case "test": {
            const test = state.tests.find((t) => t.id === row.entityId);
            return test ? `Test — ${test.name} (${test.code})` : `Test ${row.entityId}`;
          }
          case "walkin_service": {
            const service = state.walkinServices.find((s) => s.id === row.entityId);
            return service ? `Service — ${service.name}` : `Service ${row.entityId}`;
          }
          case "settings":
            return "Clinic settings";
          case "receivable_entries":
            return "Payment/write-off entry";
          default:
            return `${row.entityType} ${row.entityId}`;
        }
      };
      const readable: AuditLogReadableRow[] = rows.slice(0, limit).map((row) => ({ ...row, entityDescription: describe(row) }));
      return ok(readable);
    });
  },

  // -------------------------------------------------------------------
  // Bills
  // -------------------------------------------------------------------
  async getBill(visitId) {
    return withCaller((caller) => {
      const bill = getState().bills.find((b) => b.visitId === visitId) ?? null;
      if (!bill) return ok(null);
      // Addendum 22, item 5: derive amountReceived/pending from THIS
      // visit's own ledger rows, not the patient-wide balance — and only
      // for pharmacy/admin (get_visit_ledger_summary's own role scoping),
      // mirroring the Supabase adapter's getBill exactly. Reception gets
      // these fields left undefined rather than a FORBIDDEN failure.
      let amountReceived: number | undefined;
      let pending: number | undefined;
      if (caller.role === "pharmacy" || caller.role === "admin") {
        const entries = getState().receivableEntries.filter((e) => e.scope === "medicine" && e.visitId === visitId);
        const sumOf = (type: "due" | "payment" | "writeoff") => entries.filter((e) => e.entryType === type).reduce((sum, e) => sum + e.amount, 0);
        const totalDue = roundMoney(sumOf("due"));
        const totalPaid = roundMoney(sumOf("payment"));
        const totalWrittenOff = roundMoney(sumOf("writeoff"));
        amountReceived = totalPaid;
        pending = roundMoney(totalDue - totalPaid - totalWrittenOff);
      }
      const result: Bill = { ...bill, amountReceived, pending };
      return ok(result);
    });
  },

  // -------------------------------------------------------------------
  // Admin: sales report
  // -------------------------------------------------------------------
  async getSalesReport(filters) {
    return withCaller((caller) => {
      if (caller.role !== "admin") return forbidden<SalesReport>();
      const { fromDate, toDate, groupBy } = filters;
      const visits = getState().visits.filter(
        (v) => v.status === "dispensed" && v.dispensedAt && v.dispensedAt >= fromDate && v.dispensedAt <= toDate,
      );

      const buckets = new Map<string, SalesReportRow>();
      for (const visit of visits) {
        const bill = getState().bills.find((b) => b.visitId === visit.id);
        const receptionTotal = chargesSummaryFor(visit.id).total;
        const medicineTotal = bill?.medicineTotal ?? 0;
        // Addendum 27: split medicineTotal by bill_items.kind, scoped to
        // THIS visit's own bill only (never an unscoped read across every
        // bill_items row, which would silently pull in a walk-in bill's own
        // kind='test' rows).
        const billItems = bill ? getState().billItems.filter((i) => i.billId === bill.id) : [];
        const testsTotal = roundMoney(billItems.filter((i) => i.kind === "test").reduce((sum, i) => sum + i.lineTotal, 0));
        const medicinesTotal = roundMoney(medicineTotal - testsTotal);
        const { key, label } = salesPeriodFor(new Date(visit.dispensedAt!), groupBy);
        const row = buckets.get(key) ?? { periodStart: key, periodLabel: label, visitCount: 0, receptionTotal: 0, medicineTotal: 0, medicinesTotal: 0, testsTotal: 0, grandTotal: 0, walkinTotal: 0 };
        row.visitCount += 1;
        row.receptionTotal = roundMoney(row.receptionTotal + receptionTotal);
        row.medicineTotal = roundMoney(row.medicineTotal + medicineTotal);
        row.medicinesTotal = roundMoney(row.medicinesTotal + medicinesTotal);
        row.testsTotal = roundMoney(row.testsTotal + testsTotal);
        row.grandTotal = roundMoney(row.receptionTotal + row.medicineTotal);
        buckets.set(key, row);
      }

      // Walk-in revenue is bucketed and totalled SEPARATELY from visit revenue
      // (Addendum 11) — it is never folded into grandTotal above, which stays
      // visit-only in meaning. Only active (non-voided) bills count. A
      // walk-in bill's own kind='test' bill_items rows stay inside this
      // separate walkinTotal bucket — never merged into testsTotal above
      // (Addendum 27).
      const walkinBills = getState().walkinBills.filter((b) => b.status === "active" && b.createdAt >= fromDate && b.createdAt <= toDate);
      for (const wb of walkinBills) {
        const { key, label } = salesPeriodFor(new Date(wb.createdAt), groupBy);
        const row = buckets.get(key) ?? { periodStart: key, periodLabel: label, visitCount: 0, receptionTotal: 0, medicineTotal: 0, medicinesTotal: 0, testsTotal: 0, grandTotal: 0, walkinTotal: 0 };
        row.walkinTotal = roundMoney(row.walkinTotal + wb.grandTotal);
        buckets.set(key, row);
      }

      const rows = Array.from(buckets.values()).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
      const totals = rows.reduce(
        (acc, r) => ({
          visitCount: acc.visitCount + r.visitCount,
          receptionTotal: roundMoney(acc.receptionTotal + r.receptionTotal),
          medicineTotal: roundMoney(acc.medicineTotal + r.medicineTotal),
          medicinesTotal: roundMoney(acc.medicinesTotal + r.medicinesTotal),
          testsTotal: roundMoney(acc.testsTotal + r.testsTotal),
          grandTotal: roundMoney(acc.grandTotal + r.grandTotal),
          walkinTotal: roundMoney(acc.walkinTotal + r.walkinTotal),
        }),
        { visitCount: 0, receptionTotal: 0, medicineTotal: 0, medicinesTotal: 0, testsTotal: 0, grandTotal: 0, walkinTotal: 0 },
      );

      return ok({ groupBy, rows, totals });
    });
  },

  // -------------------------------------------------------------------
  // Admin: WhatsApp follow-up reminders
  // -------------------------------------------------------------------
  async getWhatsappReminders(filters, pagination) {
    return withCaller((caller) => {
      if (caller.role !== "admin") return forbidden<Paginated<WhatsappReminder>>();
      let rows = getState().whatsappReminders;
      if (filters.fromDate) rows = rows.filter((r) => r.scheduledFor >= filters.fromDate!);
      if (filters.toDate) rows = rows.filter((r) => r.scheduledFor <= filters.toDate!);
      rows = [...rows].sort((a, b) => b.scheduledFor.localeCompare(a.scheduledFor));
      return ok(paginate(rows, pagination));
    });
  },

  // -------------------------------------------------------------------
  // Walk-in bills (Addendum 11) — pharmacy/admin only, independent of any visit/patient.
  // -------------------------------------------------------------------
  async createWalkinBill(input) {
    return withCallerMutation((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin") return forbidden();

      // Idempotency check FIRST, before any other validation — a retry with the
      // same key must return the original bill unchanged, even if the retry's
      // payload differs (it's authoritative over whatever arrives with it).
      const existing = getState().walkinBills.find((b) => b.idempotencyKey === input.idempotencyKey);
      if (existing) {
        const items = getState().walkinBillItems.filter((i) => i.billId === existing.id).map(({ billId: _billId, ...rest }) => rest);
        return ok({ bill: withServedBy(existing), items });
      }

      const parsed = createWalkinBillSchema.safeParse(input);
      if (!parsed.success) {
        return fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid input.", { issues: parsed.error.issues });
      }
      const maxDiscount = getState().settings.maxDiscountPercent;
      if (input.discountPercent > maxDiscount) {
        return fail("VALIDATION_ERROR", `Discount cannot exceed the configured maximum of ${maxDiscount}%.`, { field: "discountPercent", max: maxDiscount });
      }

      let customerPhone: string | undefined;
      let customerPhoneDisplay: string | undefined;
      if (input.customerPhone && input.customerPhone.trim()) {
        const normalized = normalizePkPhone(input.customerPhone);
        if (!normalized) return fail("VALIDATION_ERROR", "Invalid phone number.", { field: "customerPhone" });
        customerPhone = normalized;
        customerPhoneDisplay = input.customerPhone.trim();
      }

      // Resolve each line's name/price/qty/total. Stock/test prices are always
      // server-resolved (any client-sent price for those kinds is ignored);
      // service prices are always caller-supplied — see WalkinBillLineInput's doc comment.
      interface ResolvedLine {
        kind: WalkinBillLineInput["kind"];
        medicineId: string | null;
        testId: string | null;
        serviceId: string | null;
        lineName: string;
        quantity: number;
        unitPrice: number;
        lineTotal: number;
      }
      const resolved: ResolvedLine[] = [];
      // Aggregate stock deductions per medicine, same approach as dispenseVisit.
      const stockNeeded = new Map<string, number>();
      // Addendum 15, item 3: collect test-line price overrides to record in the audit log.
      const testPriceOverrides: Array<{ testId: string; testName: string; masterPrice: number | null; enteredPrice: number }> = [];

      for (const line of input.lines) {
        if (line.kind === "stock") {
          const medicine = getState().medicines.find((m) => m.id === line.medicineId);
          if (!medicine) return fail("NOT_FOUND", "Medicine not found.", { medicineId: line.medicineId });
          if (!medicine.isActive) return fail("VALIDATION_ERROR", "Medicine is not active.", { medicineId: line.medicineId });
          const baseUnits = packToBaseUnits(line.quantity, medicine.unitsPerPack, line.isPack);
          stockNeeded.set(medicine.id, (stockNeeded.get(medicine.id) ?? 0) + baseUnits);
          const total = lineTotal(baseUnits, medicine.pricePerUnit);
          resolved.push({ kind: "stock", medicineId: medicine.id, testId: null, serviceId: null, lineName: medicine.name, quantity: baseUnits, unitPrice: medicine.pricePerUnit, lineTotal: total });
        } else if (line.kind === "test") {
          const test = getState().tests.find((t) => t.id === line.testId);
          if (!test) return fail("NOT_FOUND", "Test not found.", { testId: line.testId });
          // Addendum 15, item 3: use the caller-supplied override when sent;
          // otherwise fall back to the master price. If there's no override
          // AND no master price, there is no price to bill at all — reject
          // explicitly instead of silently billing Rs 0.
          let price: number;
          if (line.unitPrice !== undefined) {
            price = line.unitPrice;
            if (test.pricePerTest !== null && test.pricePerTest !== undefined && test.pricePerTest !== price) {
              testPriceOverrides.push({ testId: test.id, testName: test.name, masterPrice: test.pricePerTest, enteredPrice: price });
            } else if (test.pricePerTest === null || test.pricePerTest === undefined) {
              testPriceOverrides.push({ testId: test.id, testName: test.name, masterPrice: null, enteredPrice: price });
            }
          } else if (test.pricePerTest !== null && test.pricePerTest !== undefined) {
            price = test.pricePerTest;
          } else {
            return fail("VALIDATION_ERROR", "This test has no price set. Ask the admin to set it, or enter a price.", { testId: line.testId });
          }
          const total = lineTotal(line.quantity, price);
          resolved.push({ kind: "test", medicineId: null, testId: test.id, serviceId: null, lineName: test.name, quantity: line.quantity, unitPrice: price, lineTotal: total });
        } else {
          let lineName = line.lineName?.trim();
          let catalogPrice: number | undefined;
          if (line.serviceId) {
            const svc = getState().walkinServices.find((s) => s.id === line.serviceId);
            if (!svc) return fail("NOT_FOUND", "Service not found.", { serviceId: line.serviceId });
            if (!svc.isActive) return fail("VALIDATION_ERROR", "Service is not active.", { serviceId: line.serviceId });
            lineName = lineName || svc.name;
            catalogPrice = svc.defaultPrice;
          }
          if (!lineName) return fail("VALIDATION_ERROR", "A service line requires a name.", { line });
          const total = lineTotal(line.quantity, line.unitPrice);
          resolved.push({ kind: "service", medicineId: null, testId: null, serviceId: line.serviceId, lineName, quantity: line.quantity, unitPrice: line.unitPrice, lineTotal: total });
          if (line.serviceId && catalogPrice !== undefined && catalogPrice !== line.unitPrice) {
            // audited after the mutation below, once the bill id exists
          }
        }
      }

      // All-or-nothing stock check (ascending medicine id order, same rule as dispenseVisit).
      const medIdsSorted = Array.from(stockNeeded.keys()).sort();
      for (const medId of medIdsSorted) {
        const medicine = getState().medicines.find((m) => m.id === medId)!;
        const needed = stockNeeded.get(medId)!;
        if (medicine.stockOnHand < needed) {
          return fail("INSUFFICIENT_STOCK", `Insufficient stock for ${medicine.name}.`, {
            medicineId: medicine.id,
            medicineName: medicine.name,
            available: medicine.stockOnHand,
            requested: needed,
          });
        }
      }

      const subtotal = sumTotals(resolved.map((r) => r.lineTotal));
      const discountAmount = roundMoney(subtotal * (input.discountPercent / 100));
      const grandTotal = roundMoney(subtotal - discountAmount);
      if (grandTotal <= 0) return fail("VALIDATION_ERROR", "Bill total must be greater than zero.");

      // Addendum 17, A2c: default (undefined) = full total after discount.
      const received = input.amountReceived ?? grandTotal;
      if (received < 0 || received > grandTotal) {
        return fail("VALIDATION_ERROR", `Amount received must be between 0 and the total (${grandTotal}).`, { field: "amountReceived" });
      }
      // A pending walk-in balance needs a traceable identity — a walk-in customer has no patient_id, only a phone.
      if (received < grandTotal && !customerPhone) {
        return fail("VALIDATION_ERROR", "A valid phone number is required when the walk-in bill is not paid in full.", { field: "customerPhone" });
      }

      let bill!: WalkinBill & { idempotencyKey: string };
      let createdItems: WalkinBillLine[] = [];
      mutateState((draft) => {
        for (const medId of medIdsSorted) {
          const medicine = draft.medicines.find((m) => m.id === medId)!;
          const needed = stockNeeded.get(medId)!;
          medicine.stockOnHand -= needed;
        }
        const code = `W-${String(draft.walkinBillSequence).padStart(6, "0")}`;
        draft.walkinBillSequence += 1;
        bill = {
          id: mockId("walkinbill"),
          walkinBillCode: code,
          customerName: input.customerName.trim(),
          customerPhone,
          customerPhoneDisplay,
          discountPercent: input.discountPercent,
          discountAmount,
          subtotal,
          grandTotal,
          status: "active",
          createdAt: new Date().toISOString(),
          idempotencyKey: input.idempotencyKey,
          amountReceived: received,
          pending: grandTotal - received,
        };
        draft.walkinBills.push(bill);
        createdItems = resolved.map((r) => ({
          id: mockId("walkinitem"),
          kind: r.kind,
          medicineId: r.medicineId,
          testId: r.testId,
          serviceId: r.serviceId,
          lineName: r.lineName,
          quantity: r.quantity,
          unitPrice: r.unitPrice,
          lineTotal: r.lineTotal,
        }));
        draft.walkinBillItems.push(...createdItems.map((i) => ({ ...i, billId: bill.id })));
        for (const medId of medIdsSorted) {
          const needed = stockNeeded.get(medId)!;
          draft.stockMovements.push({ id: mockId("stockmv"), medicineId: medId, movementType: "sale", quantity: -needed, walkinBillCode: code, createdAt: new Date().toISOString() });
        }
      });

      // A walk-in bill with no phone is only reachable when it's paid in full
      // (the VALIDATION_ERROR above already rejects "pending without a phone"),
      // in which case there's no balance to ever track — skip the ledger entirely.
      if (customerPhone) {
        if (grandTotal > 0) {
          pushReceivableEntry({ scope: "walkin", customerPhone, customerName: bill.customerName, billId: bill.id, entryType: "due", amount: grandTotal, createdBy: caller.id });
        }
        if (received > 0) {
          pushReceivableEntry({ scope: "walkin", customerPhone, customerName: bill.customerName, billId: bill.id, entryType: "payment", amount: received, createdBy: caller.id });
        }
      }

      // Addendum 15, item 4c: exact key names the addendum specifies —
      // walkinBillCode, customerName, lineCount, walkinSubtotal,
      // discountPercent, discountAmount, total — plus testPriceOverrides
      // (item 3) alongside the full line breakdown already kept for context.
      addAudit(caller, "walkin_bill_created", "walkin_bill", bill.id, {
        walkinBillCode: bill.walkinBillCode,
        customerName: bill.customerName,
        lineCount: resolved.length,
        walkinSubtotal: bill.subtotal,
        discountPercent: bill.discountPercent,
        discountAmount: bill.discountAmount,
        total: bill.grandTotal,
        amountReceived: received,
        pending: grandTotal - received,
        testPriceOverrides,
        lines: resolved.map((r) => ({ kind: r.kind, lineName: r.lineName, quantity: r.quantity, unitPrice: r.unitPrice })),
      });
      for (const r of resolved) {
        if (r.kind === "service" && r.serviceId) {
          const svc = getState().walkinServices.find((s) => s.id === r.serviceId);
          if (svc && svc.defaultPrice !== r.unitPrice) {
            addAudit(caller, "walkin_service_price_overridden", "walkin_service", r.serviceId, {
              billId: bill.id,
              catalogPrice: svc.defaultPrice,
              enteredPrice: r.unitPrice,
            });
          }
        }
      }
      // Walk-in bills never schedule WhatsApp reminders — there is no patient/visit to remind.
      return ok({ bill: withServedBy(bill), items: createdItems });
    });
  },

  async listWalkinBills(filters, pagination) {
    return withCaller((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin") return forbidden<Paginated<WalkinBill>>();
      let rows = getState().walkinBills;
      if (filters.fromDate) rows = rows.filter((b) => b.createdAt >= filters.fromDate!);
      if (filters.toDate) rows = rows.filter((b) => b.createdAt <= filters.toDate!);
      if (filters.search && filters.search.trim()) {
        const q = filters.search.trim().toLowerCase();
        rows = rows.filter((b) => b.walkinBillCode.toLowerCase().includes(q) || b.customerName.toLowerCase().includes(q));
      }
      rows = [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const paged = paginate(rows, pagination);
      return ok({ ...paged, items: paged.items.map(withServedBy) });
    });
  },

  async getWalkinBill(billId) {
    return withCaller((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin") return forbidden<{ bill: WalkinBill; items: WalkinBillLine[] }>();
      const bill = getState().walkinBills.find((b) => b.id === billId);
      if (!bill) return fail("NOT_FOUND", "Walk-in bill not found.");
      const items = getState().walkinBillItems.filter((i) => i.billId === billId).map(({ billId: _billId, ...rest }) => rest);
      return ok({ bill: withServedBy(bill), items });
    });
  },

  async voidWalkinBill(billId, reason) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<WalkinBill>();
      const parsed = voidWalkinBillSchema.safeParse({ reason });
      if (!parsed.success) return fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid input.");
      const bill = getState().walkinBills.find((b) => b.id === billId);
      if (!bill) return fail("NOT_FOUND", "Walk-in bill not found.");
      if (bill.status === "voided") return fail("BILL_ALREADY_VOIDED", "This bill has already been voided.");

      const items = getState().walkinBillItems.filter((i) => i.billId === billId);
      mutateState((draft) => {
        const b = draft.walkinBills.find((x) => x.id === billId)!;
        b.status = "voided";
        b.voidedAt = new Date().toISOString();
        b.voidReason = reason.trim();
        draft.billVoids.push({ billId, reason: reason.trim(), voidedBy: caller.id, voidedAt: b.voidedAt });
        for (const item of items) {
          if (item.kind === "stock" && item.medicineId) {
            const medicine = draft.medicines.find((m) => m.id === item.medicineId);
            if (medicine) medicine.stockOnHand += item.quantity;
            draft.stockMovements.push({
              id: mockId("stockmv"),
              medicineId: item.medicineId,
              movementType: "adjustment",
              quantity: item.quantity,
              reason: `Walk-in bill ${b.walkinBillCode} voided: ${reason.trim()}`,
              walkinBillCode: b.walkinBillCode,
              createdAt: new Date().toISOString(),
            });
          }
        }
      });
      const updated = getState().walkinBills.find((b) => b.id === billId)!;
      // Addendum 17, A2c gap: a voided bill can never be paid against again —
      // auto-write-off any remaining balance so get_balance doesn't keep
      // reporting a phantom receivable for it forever.
      if (updated.customerPhone) {
        const remaining = balanceFor("walkin", { customerPhone: updated.customerPhone });
        if (remaining > 0) {
          pushReceivableEntry({
            scope: "walkin",
            customerPhone: updated.customerPhone,
            customerName: updated.customerName,
            billId,
            entryType: "writeoff",
            amount: remaining,
            note: `auto write-off: walk-in bill ${updated.walkinBillCode} voided`,
            createdBy: caller.id,
          });
        }
      }
      addAudit(caller, "walkin_bill_voided", "walkin_bill", billId, { reason: reason.trim(), walkinBillCode: updated.walkinBillCode });
      return ok(withServedBy(updated));
    });
  },

  // -------------------------------------------------------------------
  // Walk-in services catalog (Addendum 14A) — admin writes, pharmacy+admin read active.
  // -------------------------------------------------------------------
  async getWalkinServices(includeInactive = false) {
    return withCaller((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin") return forbidden<WalkinServiceCatalogItem[]>();
      let rows = getState().walkinServices;
      if (!includeInactive || caller.role !== "admin") rows = rows.filter((s) => s.isActive);
      return ok([...rows].sort((a, b) => a.name.localeCompare(b.name)));
    });
  },

  async createWalkinService(name, defaultPrice) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<WalkinServiceCatalogItem>();
      const nameParsed = walkinServiceNameSchema.safeParse(name);
      if (!nameParsed.success) return fail("VALIDATION_ERROR", nameParsed.error.issues[0]?.message ?? "Invalid name.", { field: "name" });
      const priceParsed = walkinServicePriceSchema.safeParse(defaultPrice);
      if (!priceParsed.success) return fail("VALIDATION_ERROR", "Price must be a non-negative whole number.", { field: "defaultPrice" });
      const trimmed = nameParsed.data;
      const dup = getState().walkinServices.find((s) => s.name.toLowerCase() === trimmed.toLowerCase());
      if (dup) return fail("VALIDATION_ERROR", "A service with this name already exists.", { field: "name" });
      let created!: WalkinServiceCatalogItem;
      mutateState((draft) => {
        created = { id: mockId("wsvc"), name: trimmed, defaultPrice, isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
        draft.walkinServices.push(created);
      });
      addAudit(caller, "walkin_service_created", "walkin_service", created.id, { name: trimmed, defaultPrice });
      return ok(created);
    });
  },

  async renameWalkinService(id, name) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<WalkinServiceCatalogItem>();
      const nameParsed = walkinServiceNameSchema.safeParse(name);
      if (!nameParsed.success) return fail("VALIDATION_ERROR", nameParsed.error.issues[0]?.message ?? "Invalid name.", { field: "name" });
      const trimmed = nameParsed.data;
      const existing = getState().walkinServices.find((s) => s.id === id);
      if (!existing) return fail("NOT_FOUND", "Service not found.");
      const dup = getState().walkinServices.find((s) => s.id !== id && s.name.toLowerCase() === trimmed.toLowerCase());
      if (dup) return fail("VALIDATION_ERROR", "A service with this name already exists.", { field: "name" });
      const oldName = existing.name;
      mutateState((draft) => {
        const s = draft.walkinServices.find((x) => x.id === id)!;
        s.name = trimmed;
        s.updatedAt = new Date().toISOString();
      });
      addAudit(caller, "walkin_service_renamed", "walkin_service", id, { oldName, newName: trimmed });
      return ok(getState().walkinServices.find((s) => s.id === id)!);
    });
  },

  async repriceWalkinService(id, newPrice) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<WalkinServiceCatalogItem>();
      const priceParsed = walkinServicePriceSchema.safeParse(newPrice);
      if (!priceParsed.success) return fail("VALIDATION_ERROR", "Price must be a non-negative whole number.", { field: "defaultPrice" });
      const existing = getState().walkinServices.find((s) => s.id === id);
      if (!existing) return fail("NOT_FOUND", "Service not found.");
      const oldPrice = existing.defaultPrice;
      mutateState((draft) => {
        const s = draft.walkinServices.find((x) => x.id === id)!;
        s.defaultPrice = newPrice;
        s.updatedAt = new Date().toISOString();
      });
      if (oldPrice !== newPrice) {
        addAudit(caller, "walkin_service_repriced", "walkin_service", id, { oldPrice, newPrice });
      }
      return ok(getState().walkinServices.find((s) => s.id === id)!);
    });
  },

  async deactivateWalkinService(id) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<void>();
      const existing = getState().walkinServices.find((s) => s.id === id);
      if (!existing) return fail("NOT_FOUND", "Service not found.");
      mutateState((draft) => {
        const s = draft.walkinServices.find((x) => x.id === id)!;
        s.isActive = false;
        s.updatedAt = new Date().toISOString();
      });
      addAudit(caller, "walkin_service_deactivated", "walkin_service", id, {});
      return ok(undefined);
    });
  },

  async reactivateWalkinService(id) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<void>();
      const existing = getState().walkinServices.find((s) => s.id === id);
      if (!existing) return fail("NOT_FOUND", "Service not found.");
      mutateState((draft) => {
        const s = draft.walkinServices.find((x) => x.id === id)!;
        s.isActive = true;
        s.updatedAt = new Date().toISOString();
      });
      addAudit(caller, "walkin_service_reactivated", "walkin_service", id, {});
      return ok(undefined);
    });
  },

  // -------------------------------------------------------------------
  // Pending (partial) payments ledger (Addendum 17, Part A) — role-scoped per
  // Part A3: reception reads charges+medicine (receives charges only);
  // pharmacy reads+receives medicine (by patientId) + walkin (by
  // customerPhone); admin all scopes; doctor FORBIDDEN entirely.
  // -------------------------------------------------------------------
  async getBalance(identity) {
    return withCaller((caller) => {
      if (caller.role === "doctor") return fail<ReceivableBalance[]>("FORBIDDEN", "Doctors have no access to balance information.");
      const allowed = allowedReadScopesFor(caller.role);
      let scopes: ReceivableScope[] = allowed;
      let resolvedIdentity: ReceivableIdentity = identity;
      if ("patientId" in identity) {
        // walkin is phone-identified only; a patientId lookup can never surface it.
        scopes = allowed.filter((s) => s !== "walkin");
      } else if (!allowed.includes("walkin")) {
        return ok([]); // caller allowed no phone-identified scope at all (reception)
      } else {
        const normalized = normalizePkPhone(identity.customerPhone);
        if (!normalized) return fail("VALIDATION_ERROR", "Customer phone is not a valid Pakistani number.", { field: "identity" });
        resolvedIdentity = { customerPhone: normalized };
        scopes = ["walkin"];
      }
      const rows: ReceivableBalance[] = scopes
        .map((scope) => ({ scope, balance: balanceFor(scope, resolvedIdentity) }))
        .filter((row) =>
          getState().receivableEntries.some(
            (e) => e.scope === row.scope && ("patientId" in resolvedIdentity ? e.patientId === resolvedIdentity.patientId : e.customerPhone === resolvedIdentity.customerPhone),
          ),
        );
      return ok(rows);
    });
  },

  async receivePendingPayment(input) {
    return withCallerMutation((caller) => {
      if (!input.idempotencyKey) return fail("VALIDATION_ERROR", "Idempotency key is required.", { field: "idempotencyKey" });

      const existingEntry = getState().receivableEntries.find((e) => e.idempotencyKey === input.idempotencyKey);
      if (existingEntry) {
        const identity: ReceivableIdentity = existingEntry.patientId ? { patientId: existingEntry.patientId } : { customerPhone: existingEntry.customerPhone! };
        return ok({ entryId: existingEntry.id, newBalance: balanceFor(existingEntry.scope, identity) });
      }

      if (caller.role === "receptionist" && input.scope !== "charges") return forbidden<{ entryId: string; newBalance: number }>();
      if (caller.role === "pharmacy" && input.scope !== "medicine" && input.scope !== "walkin") return forbidden<{ entryId: string; newBalance: number }>();
      if (caller.role !== "receptionist" && caller.role !== "pharmacy" && caller.role !== "admin") return forbidden<{ entryId: string; newBalance: number }>();

      if ("patientId" in input.identity && input.scope === "walkin") {
        return fail("VALIDATION_ERROR", "The walkin scope is identified by phone, not patientId.", { field: "identity" });
      }
      if ("customerPhone" in input.identity && input.scope !== "walkin") {
        return fail("VALIDATION_ERROR", `The ${input.scope} scope is identified by patientId, not phone.`, { field: "identity" });
      }

      if (!input.amount || input.amount <= 0) {
        return fail("VALIDATION_ERROR", "Amount must be a positive number.", { field: "amount" });
      }

      let customerPhone: string | undefined;
      let customerName: string | undefined;
      if ("customerPhone" in input.identity) {
        const normalized = normalizePkPhone(input.identity.customerPhone);
        if (!normalized) return fail("VALIDATION_ERROR", "Customer phone is not a valid Pakistani number.", { field: "identity" });
        customerPhone = normalized;
        customerName = getState()
          .receivableEntries.filter((e) => e.customerPhone === normalized && e.scope === "walkin")
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.customerName;
      }
      const resolvedIdentity: ReceivableIdentity = "patientId" in input.identity ? { patientId: input.identity.patientId } : { customerPhone: customerPhone! };

      const balance = balanceFor(input.scope, resolvedIdentity);
      if (input.amount > balance) {
        return fail("VALIDATION_ERROR", `Amount ${input.amount} exceeds the current balance of ${balance}.`, { field: "amount", balance });
      }

      let entryId!: string;
      mutateState((draft) => {
        entryId = mockId("recv");
        draft.receivableEntries.push({
          id: entryId,
          scope: input.scope,
          patientId: "patientId" in resolvedIdentity ? resolvedIdentity.patientId : undefined,
          customerPhone,
          customerName,
          entryType: "payment",
          amount: input.amount,
          note: input.note,
          idempotencyKey: input.idempotencyKey,
          createdBy: caller.id,
          createdAt: new Date().toISOString(),
        });
      });
      addAudit(caller, "pending_payment_received", "receivable_entries", entryId, { scope: input.scope, amount: input.amount, identity: resolvedIdentity });
      return ok({ entryId, newBalance: balance - input.amount });
    });
  },

  async writeOffPending(input) {
    return withCallerMutation((caller) => {
      if (caller.role !== "admin") return forbidden<{ entryId: string; newBalance: number }>();
      if (!input.reason || input.reason.trim().length < 5) {
        return fail("VALIDATION_ERROR", "A reason of at least 5 characters is required.", { field: "reason" });
      }
      if (!input.amount || input.amount <= 0) {
        return fail("VALIDATION_ERROR", "Amount must be a positive number.", { field: "amount" });
      }

      let customerPhone: string | undefined;
      let customerName: string | undefined;
      if ("customerPhone" in input.identity) {
        const normalized = normalizePkPhone(input.identity.customerPhone);
        if (!normalized) return fail("VALIDATION_ERROR", "Customer phone is not a valid Pakistani number.", { field: "identity" });
        customerPhone = normalized;
        customerName = getState()
          .receivableEntries.filter((e) => e.customerPhone === normalized && e.scope === "walkin")
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.customerName;
      }
      const resolvedIdentity: ReceivableIdentity = "patientId" in input.identity ? { patientId: input.identity.patientId } : { customerPhone: customerPhone! };

      const balance = balanceFor(input.scope, resolvedIdentity);
      if (input.amount > balance) {
        return fail("VALIDATION_ERROR", `Amount ${input.amount} exceeds the current balance of ${balance}.`, { field: "amount", balance });
      }

      let entryId!: string;
      mutateState((draft) => {
        entryId = mockId("recv");
        draft.receivableEntries.push({
          id: entryId,
          scope: input.scope,
          patientId: "patientId" in resolvedIdentity ? resolvedIdentity.patientId : undefined,
          customerPhone,
          customerName,
          entryType: "writeoff",
          amount: input.amount,
          note: input.reason,
          createdBy: caller.id,
          createdAt: new Date().toISOString(),
        });
      });
      addAudit(caller, "pending_balance_written_off", "receivable_entries", entryId, { scope: input.scope, amount: input.amount, reason: input.reason, identity: resolvedIdentity });
      return ok({ entryId, newBalance: balance - input.amount });
    });
  },

  // -------------------------------------------------------------------
  // Addendum 21: pharmacy-safe per-visit medicine balance/payment, ledger
  // summaries, admin receivables list — mirror 0029's SQL semantics exactly.
  // -------------------------------------------------------------------
  async getVisitMedicineBalance(visitId) {
    return withCaller((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin") return forbidden<number>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      return ok(balanceFor("medicine", { patientId: visit.patientId }));
    });
  },

  async receiveMedicinePaymentForVisit(input) {
    return withCallerMutation((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin") return forbidden<{ entryId: string; newBalance: number }>();
      if (!input.idempotencyKey) return fail("VALIDATION_ERROR", "Idempotency key is required.", { field: "idempotencyKey" });

      const existingEntry = getState().receivableEntries.find((e) => e.idempotencyKey === input.idempotencyKey);
      if (existingEntry) {
        return ok({ entryId: existingEntry.id, newBalance: balanceFor(existingEntry.scope, { patientId: existingEntry.patientId! }) });
      }

      const visit = getState().visits.find((v) => v.id === input.visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");

      if (!input.amount || input.amount <= 0) {
        return fail("VALIDATION_ERROR", "Amount must be a positive number.", { field: "amount" });
      }

      const identity: ReceivableIdentity = { patientId: visit.patientId };
      const balance = balanceFor("medicine", identity);
      if (input.amount > balance) {
        return fail("VALIDATION_ERROR", `Amount ${input.amount} exceeds the current balance of ${balance}.`, { field: "amount", balance });
      }

      let entryId!: string;
      mutateState((draft) => {
        entryId = mockId("recv");
        draft.receivableEntries.push({
          id: entryId,
          scope: "medicine",
          patientId: visit.patientId,
          // Addendum 22 Fix A (mirrors 0029's SQL fix exactly): visitId is
          // NULL on the ledger row — a medicine payment settles the
          // patient's whole medicine balance, not the visit it happened to
          // be taken on. The audit entry below still records input.visitId
          // for traceability.
          visitId: undefined,
          entryType: "payment",
          amount: input.amount,
          note: input.note,
          idempotencyKey: input.idempotencyKey,
          createdBy: caller.id,
          createdAt: new Date().toISOString(),
        });
      });
      addAudit(caller, "pending_payment_received", "receivable_entries", entryId, { scope: "medicine", amount: input.amount, visitId: input.visitId });
      return ok({ entryId, newBalance: balance - input.amount });
    });
  },

  async getVisitLedgerSummary(visitId, scope) {
    return withCaller((caller) => {
      if (scope === "charges" && caller.role !== "receptionist" && caller.role !== "admin") return forbidden<LedgerSummary>();
      if (scope === "medicine" && caller.role !== "pharmacy" && caller.role !== "admin") return forbidden<LedgerSummary>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      const entries = getState().receivableEntries.filter((e) => e.scope === scope && e.visitId === visitId);
      const sumOf = (type: "due" | "payment" | "writeoff") => entries.filter((e) => e.entryType === type).reduce((sum, e) => sum + e.amount, 0);
      const totalDue = roundMoney(sumOf("due"));
      const totalPaid = roundMoney(sumOf("payment"));
      const totalWrittenOff = roundMoney(sumOf("writeoff"));
      return ok({ totalDue, totalPaid, totalWrittenOff, pending: roundMoney(totalDue - totalPaid - totalWrittenOff) });
    });
  },

  async getWalkinLedgerSummary(billId) {
    return withCaller((caller) => {
      if (caller.role !== "pharmacy" && caller.role !== "admin") return forbidden<LedgerSummary>();
      const bill = getState().walkinBills.find((b) => b.id === billId);
      if (!bill) return fail("NOT_FOUND", "Bill not found.");
      const entries = getState().receivableEntries.filter((e) => e.scope === "walkin" && e.billId === billId);
      const sumOf = (type: "due" | "payment" | "writeoff") => entries.filter((e) => e.entryType === type).reduce((sum, e) => sum + e.amount, 0);
      const totalDue = roundMoney(sumOf("due"));
      const totalPaid = roundMoney(sumOf("payment"));
      const totalWrittenOff = roundMoney(sumOf("writeoff"));
      return ok({ totalDue, totalPaid, totalWrittenOff, pending: roundMoney(totalDue - totalPaid - totalWrittenOff) });
    });
  },

  async listReceivables() {
    return withCaller((caller) => {
      if (caller.role !== "admin") return forbidden<ReceivableListRow[]>();
      const state = getState();
      const groups = new Map<string, { scope: ReceivableScope; patientId?: string; customerPhone?: string; customerName?: string; lastActivityAt: string }>();
      for (const e of state.receivableEntries) {
        const key = `${e.scope}:${e.patientId ?? e.customerPhone}`;
        const existing = groups.get(key);
        if (!existing || e.createdAt > existing.lastActivityAt) {
          groups.set(key, { scope: e.scope, patientId: e.patientId, customerPhone: e.customerPhone, customerName: e.customerName, lastActivityAt: e.createdAt });
        }
      }
      const rows: ReceivableListRow[] = [];
      for (const g of groups.values()) {
        const identity: ReceivableIdentity = g.patientId ? { patientId: g.patientId } : { customerPhone: g.customerPhone! };
        const balance = balanceFor(g.scope, identity);
        if (balance <= 0) continue;
        const patient = g.patientId ? state.patients.find((p) => p.id === g.patientId) : undefined;
        rows.push({
          scope: g.scope,
          displayName: patient?.fullName ?? g.customerName ?? g.customerPhone ?? "Unknown",
          balance,
          lastActivityAt: g.lastActivityAt,
          patientId: g.patientId,
          customerPhone: g.customerPhone,
        });
      }
      rows.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
      return ok(rows);
    });
  },

  async listChargesReceivables() {
    return withCaller((caller) => {
      if (caller.role !== "receptionist" && caller.role !== "admin") return forbidden<ChargesReceivableRow[]>();
      const state = getState();
      const balanceByPatient = new Map<string, number>();
      for (const e of state.receivableEntries) {
        if (e.scope !== "charges" || !e.patientId) continue;
        if (!balanceByPatient.has(e.patientId)) balanceByPatient.set(e.patientId, balanceFor("charges", { patientId: e.patientId }));
      }
      const rows: ChargesReceivableRow[] = [];
      for (const [patientId, balance] of balanceByPatient) {
        if (balance <= 0) continue;
        const patient = state.patients.find((p) => p.id === patientId);
        if (!patient) continue;
        const lastVisit = state.visits
          .filter((v) => v.patientId === patientId)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
        rows.push({
          patientId,
          patientName: patient.fullName,
          patientCode: patient.patientCode,
          phoneDisplay: patient.phoneDisplay,
          balance,
          lastVisitAt: lastVisit?.createdAt ?? null,
        });
      }
      rows.sort((a, b) => (b.lastVisitAt ?? "").localeCompare(a.lastVisitAt ?? ""));
      return ok(rows.slice(0, 200));
    });
  },

  async listReceivableEntries(scope, identity) {
    return withCaller((caller) => {
      if (caller.role !== "admin") return forbidden<ReceivableEntryRow[]>();
      const state = getState();
      const entries = state.receivableEntries
        .filter((e) => e.scope === scope)
        .filter((e) => ("patientId" in identity ? e.patientId === identity.patientId : e.customerPhone === identity.customerPhone))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 200);
      const rows: ReceivableEntryRow[] = entries.map((e) => ({
        createdAt: e.createdAt,
        entryType: e.entryType,
        amount: e.amount,
        note: e.note,
        createdByName: state.users.find((u) => u.id === e.createdBy)?.fullName ?? "Unknown",
      }));
      return ok(rows);
    });
  },
};

export { resetDemoData };
