import type {
  AppSettings,
  AuditLogRow,
  Bill,
  BillItem,
  ChargesSummary,
  ChargeLineType,
  DataContract,
  ErrorCode,
  ListItem,
  Medicine,
  Paginated,
  PaginationParams,
  Patient,
  PharmacyPatientView,
  Result,
  Role,
  SalesReport,
  SalesReportRow,
  StoredVisit,
  UserProfile,
  Visit,
  VisitChargeLine,
  WhatsappReminder,
} from "@/lib/data/contract";
import { isValidTransition, canCancel, canReopen } from "@/lib/visit-status";
import { karachiDateKey } from "@/lib/datetime";
import { normalizePkPhone } from "@/lib/phone";
import { packToBaseUnits, lineTotal, sumTotals, roundMoney } from "@/lib/money";
import { getState, mutateState, resetDemoData } from "./store";
import { mockId } from "./ids";
import { matchesPatientSearch, nextPatientCode, scopePatientForRole, scopeVisitForRole } from "./helpers";
import { publishVisitEvent } from "./realtime";
import { applyDevLatencyAndFaults } from "./dev-controls";
import { readSessionCookieClient, setSessionCookie, clearSessionCookie } from "./session";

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
  return { visitId, lines, total, finalized: !!visit?.chargesFinalizedAt };
}

/**
 * Syncs the visit_charges draft against the visit's current ordered tests.
 * Runs every time finishVisit runs (first Finish, or after a doctor reopen),
 * never once charges are finalized (Addendum 8, correction A):
 *  - consultation line: created once; existing amount is left untouched.
 *  - test lines: added for newly-ordered tests, removed for de-ordered tests,
 *    existing lines (and their edited amounts) are preserved.
 *  - "other" lines: never touched.
 * Idempotent — running it twice in a row with no test changes is a no-op.
 */
function syncChargesDraft(visit: StoredVisit): void {
  mutateState((draft) => {
    const existing = draft.visitCharges.filter((c) => c.visitId === visit.id);
    const maxSortOrder = existing.length ? Math.max(...existing.map((c) => c.sortOrder)) : -1;
    let nextSortOrder = maxSortOrder + 1;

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

    const testsState = getState().tests;
    const orderedTestIds = new Set(visit.testIds);
    const existingTestLines = existing.filter((c) => c.lineType === "test");

    // Remove lines for tests no longer ordered.
    const linesToRemove = existingTestLines.filter((line) => !line.testId || !orderedTestIds.has(line.testId));
    for (const line of linesToRemove) {
      const idx = draft.visitCharges.findIndex((c) => c.id === line.id);
      if (idx !== -1) draft.visitCharges.splice(idx, 1);
    }

    // Add lines for newly-ordered tests that have no line yet.
    const existingTestIds = new Set(existingTestLines.filter((l) => !linesToRemove.includes(l)).map((l) => l.testId));
    for (const testId of visit.testIds) {
      if (existingTestIds.has(testId)) continue;
      const test = testsState.find((t) => t.id === testId);
      draft.visitCharges.push({
        id: mockId("vc"),
        visitId: visit.id,
        lineType: "test",
        description: test?.name ?? "Test",
        amount: test?.pricePerTest ?? undefined,
        testId,
        customText: null,
        sortOrder: nextSortOrder++,
      });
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
      return ok(scopeVisitForRole(withPatientInfo(visit), caller.role) as Visit);
    });
  },

  async getTodayVisits(pagination) {
    return withCaller((caller) => {
      if (caller.role === "doctor" || caller.role === "pharmacy") return forbidden<Paginated<Visit>>();
      const todayStr = new Date().toDateString();
      const visits = getState()
        .visits.filter((v) => new Date(v.createdAt).toDateString() === todayStr)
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

  async finalizeCharges(visitId) {
    return withCallerMutation((caller) => {
      if (caller.role !== "receptionist" && caller.role !== "admin") return forbidden<{ visit: Visit; charges: ChargesSummary }>();
      const visit = getState().visits.find((v) => v.id === visitId);
      if (!visit) return fail("NOT_FOUND", "Visit not found.");
      if (visit.status !== "prescribed") return fail("INVALID_TRANSITION", "Only a prescribed visit's charges can be finalized.");

      // Idempotent: calling again with no reopen in between is a complete no-op (double-click-safe).
      if (visit.chargesFinalizedAt) {
        return ok({ visit: withPatientInfo(visit), charges: chargesSummaryFor(visitId) });
      }

      const lines = getState().visitCharges.filter((c) => c.visitId === visitId);
      const hasConsultation = lines.some((l) => l.lineType === "consultation");
      if (!hasConsultation) return fail("VALIDATION_ERROR", "The consultation line is missing.");
      const missingAmount = lines.find((l) => l.amount === undefined || l.amount === null);
      if (missingAmount) {
        return fail("VALIDATION_ERROR", "Every charge line needs an amount before finalizing.", { lineId: missingAmount.id });
      }

      const previousTotal = chargesSummaryFor(visitId).total;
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

      const charges = chargesSummaryFor(visitId);
      addAudit(caller, "charges_finalized", "visit", visitId, { revision: updatedVisit!.receiptRevision, previousTotal, total: charges.total });
      publishVisitEvent({ type: "visit_changed", visitId, recipients: { roles: ["receptionist", "pharmacy"] } });
      return ok({ visit: withPatientInfo(updatedVisit!), charges });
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
      return ok(withPatientInfoMany(visits).map((v) => scopeVisitForRole(v, caller.role) as Visit));
    });
  },

  async dispenseVisit(visitId, lines, addedLines = [], discountPercent = 0) {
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

      for (const line of lines) {
        const vm = visit.medicines.find((m) => m.id === line.visitMedicineId);
        if (!vm) return fail("VALIDATION_ERROR", "A line does not belong to this visit.", { visitMedicineId: line.visitMedicineId });
        if (!vm.medicineId) return fail("VALIDATION_ERROR", "Free-text medicines cannot be dispensed.", { visitMedicineId: line.visitMedicineId });
        const medicine = getState().medicines.find((m) => m.id === vm.medicineId);
        if (!medicine) return fail("NOT_FOUND", "Medicine not found.");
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
      mutateState((draft) => {
        const v = draft.visits.find((x) => x.id === visitId)!;
        const lineTotals: number[] = [];
        const items: BillItem[] = [];
        for (const medId of medicineIdsSorted) {
          const medicine = draft.medicines.find((m) => m.id === medId)!;
          const entry = aggregated.get(medId)!;
          medicine.stockOnHand -= entry.baseUnits;
          const total = lineTotal(entry.baseUnits, medicine.pricePerUnit);
          lineTotals.push(total);
          items.push({
            id: mockId("billitem"),
            billId: "", // filled in below once the bill id is known
            medicineId: medicine.id,
            medicineName: medicine.name,
            quantity: entry.baseUnits,
            isPack: false, // billItems record base units — the pack/unit choice at entry time doesn't change what was actually dispensed
            pricePerUnit: medicine.pricePerUnit,
            lineTotal: total,
            source: entry.source,
          });
        }
        const medicineSubtotal = sumTotals(lineTotals);
        const discountAmount = roundMoney(medicineSubtotal * (discountPercent / 100));
        const medicineTotal = roundMoney(medicineSubtotal - discountAmount);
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
        };
        draft.billSequence += 1;
        draft.bills.push(bill);
        createdBillItems = items.map((item) => ({ ...item, billId: bill!.id }));
        draft.billItems.push(...createdBillItems);
        v.status = "dispensed";
        v.dispensedAt = new Date().toISOString();
      });

      const updatedVisit = getState().visits.find((v) => v.id === visitId)!;
      addAudit(caller, "visit_dispensed", "visit", visitId, {
        billId: bill!.id,
        medicineSubtotal: bill!.medicineSubtotal,
        discountPercent: bill!.discountPercent,
        discountAmount: bill!.discountAmount,
        medicineTotal: bill!.medicineTotal,
      });
      const pharmacyAdded = createdBillItems.filter((i) => i.source === "pharmacy_added");
      if (pharmacyAdded.length > 0) {
        addAudit(caller, "pharmacy_medicines_added", "visit", visitId, {
          billId: bill!.id,
          medicines: pharmacyAdded.map((i) => ({ medicineId: i.medicineId, medicineName: i.medicineName, quantity: i.quantity })),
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
      return ok({ visit: withPatientInfo(updatedVisit), bill: bill!, billItems: createdBillItems });
    });
  },

  async getBillItems(billId) {
    return withCaller((caller) => {
      if (caller.role === "pharmacy" || caller.role === "receptionist" || caller.role === "admin") {
        return ok(getState().billItems.filter((i) => i.billId === billId));
      }
      return forbidden<BillItem[]>();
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
    return withCaller(() => ok(getState().symptoms));
  },
  async getDiagnoses() {
    return withCaller(() => ok(getState().diagnoses));
  },
  async getTests() {
    return withCaller(() => ok(getState().tests));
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
      if (caller.role !== "receptionist" && caller.role !== "admin") return forbidden();
      const doctors = getState()
        .users.filter((u) => u.role === "doctor" && u.isActive)
        .map((u) => ({ id: u.id, fullName: u.fullName, designation: u.designation }));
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

  // -------------------------------------------------------------------
  // Bills
  // -------------------------------------------------------------------
  async getBill(visitId) {
    return withCaller(() => {
      const bill = getState().bills.find((b) => b.visitId === visitId) ?? null;
      return ok(bill);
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
        const { key, label } = salesPeriodFor(new Date(visit.dispensedAt!), groupBy);
        const row = buckets.get(key) ?? { periodStart: key, periodLabel: label, visitCount: 0, receptionTotal: 0, medicineTotal: 0, grandTotal: 0 };
        row.visitCount += 1;
        row.receptionTotal = roundMoney(row.receptionTotal + receptionTotal);
        row.medicineTotal = roundMoney(row.medicineTotal + medicineTotal);
        row.grandTotal = roundMoney(row.receptionTotal + row.medicineTotal);
        buckets.set(key, row);
      }

      const rows = Array.from(buckets.values()).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
      const totals = rows.reduce(
        (acc, r) => ({
          visitCount: acc.visitCount + r.visitCount,
          receptionTotal: roundMoney(acc.receptionTotal + r.receptionTotal),
          medicineTotal: roundMoney(acc.medicineTotal + r.medicineTotal),
          grandTotal: roundMoney(acc.grandTotal + r.grandTotal),
        }),
        { visitCount: 0, receptionTotal: 0, medicineTotal: 0, grandTotal: 0 },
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
};

export { resetDemoData };
