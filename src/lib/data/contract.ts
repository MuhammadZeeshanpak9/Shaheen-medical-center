import type { VisitStatus } from "@/lib/visit-status";

/** Every contract function returns this — never a thrown raw error. */
export type Result<T> =
  | { ok: true; data: T }
  | { ok: false; code: ErrorCode; message: string; details?: unknown };

export type ErrorCode =
  | "VALIDATION_ERROR"
  | "OPEN_VISIT_EXISTS"
  | "INSUFFICIENT_STOCK"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_TRANSITION"
  | "ALREADY_BILLED"
  | "UNAUTHENTICATED"
  | "CHARGES_NOT_FINALIZED"
  | "CHARGES_LOCKED"
  | "UNKNOWN_ERROR";

export type Role = "admin" | "receptionist" | "doctor" | "pharmacy";

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface PaginationParams {
  page?: number;
  pageSize?: number;
}

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

export interface UserProfile {
  id: string;
  username: string;
  fullName: string;
  role: Role;
  designation?: string;
  isActive: boolean;
  createdAt: string;
}

export interface Patient {
  id: string;
  patientCode: string;
  fullName: string;
  phone: string; // normalized, digit-only
  phoneDisplay: string; // as entered
  age?: number;
  gender?: "male" | "female" | "other";
  address?: string;
  createdAt: string;
}

/** Role-scoped patient projection returned to a pharmacy caller — no phone/age/address/gender. */
export interface PharmacyPatientView {
  id: string;
  patientCode: string;
  fullName: string;
}

export interface ListItem {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  /** Only meaningful for listType "test". Null means reception must enter the amount manually when charges are drafted. */
  pricePerTest?: number | null;
}

export interface Medicine {
  id: string;
  code: string;
  name: string;
  company?: string;
  unitsPerPack: number;
  pricePerUnit: number;
  stockOnHand: number; // in base units
  isActive: boolean;
}

export interface VisitMedicineLine {
  id: string;
  medicineId: string | null;
  medicineName: string;
  customText: string | null;
  quantity: number;
  isPack: boolean;
  instructions?: string;
}

/** Stored visit shape — no patient name/code here; those are denormalized onto `Visit` at read time so they're always fresh. */
export interface StoredVisit {
  id: string;
  patientId: string;
  doctorId: string | null;
  createdBy: string;
  status: VisitStatus;
  /** Prefilled value, editable only while status is waiting/in_consultation. After Finish, the source of truth is the charges "consultation" line. */
  consultationFee: number;
  vitals?: Record<string, number>;
  symptomIds: string[];
  diagnosisIds: string[];
  testIds: string[];
  medicines: VisitMedicineLine[];
  createdAt: string;
  prescribedAt?: string;
  dispensedAt?: string;
  cancelledAt?: string;
  cancelReason?: string;
  chargesFinalizedAt?: string;
  chargesFinalizedBy?: string;
  receiptNumber?: string;
  receiptRevision?: number;
}

/** Public visit shape returned by the contract — adds the patient's name/code, denormalized at read time. */
export interface Visit extends StoredVisit {
  patientName: string;
  patientCode: string;
}

export type ChargeLineType = "consultation" | "test" | "other";

export interface VisitChargeLine {
  id: string;
  visitId: string;
  lineType: ChargeLineType;
  description: string;
  /** Required before finalize; may be left unset for a "test" line when the test has no pricePerTest. */
  amount?: number;
  testId: string | null;
  customText: string | null;
  sortOrder: number;
}

/** Pharmacy never receives this — only a finalized boolean, exposed via Visit.chargesFinalizedAt's presence. */
export interface ChargesSummary {
  visitId: string;
  lines: VisitChargeLine[];
  total: number;
  finalized: boolean;
}

/** Visit shape returned to a pharmacy-role caller — strips money, vitals, and receipt fields (Addendum 8/9). */
export type PharmacyVisitView = Omit<
  Visit,
  "consultationFee" | "vitals" | "receiptNumber" | "receiptRevision" | "chargesFinalizedBy" | "cancelReason"
> & { chargesFinalizedAt?: string };

export interface Bill {
  id: string;
  billNumber: number;
  visitId: string;
  consultationFee: number;
  /** Sum of bill_items line totals before any discount is applied. */
  medicineSubtotal: number;
  /** 0-100. Applied to medicineSubtotal only — never to reception's consultation/test charges. */
  discountPercent: number;
  discountAmount: number;
  /** medicineSubtotal - discountAmount. */
  medicineTotal: number;
  grandTotal: number;
  createdAt: string;
}

export type SalesReportGroupBy = "day" | "week" | "month";

/** One row per period (Asia/Karachi calendar), counting only dispensed visits dispensed within that period. */
export interface SalesReportRow {
  /** "YYYY-MM-DD" for day, the Monday of the week for week, "YYYY-MM-01" for month. */
  periodStart: string;
  periodLabel: string;
  visitCount: number;
  receptionTotal: number;
  medicineTotal: number;
  grandTotal: number;
}

export interface SalesReport {
  groupBy: SalesReportGroupBy;
  rows: SalesReportRow[];
  totals: { visitCount: number; receptionTotal: number; medicineTotal: number; grandTotal: number };
}

/**
 * What pharmacy actually dispensed for a bill — distinct from visit.medicines
 * (the doctor's prescription, immutable once written). A "pharmacy_added" line
 * is a medicine pharmacy chose to include at dispense time that the doctor did
 * not prescribe; it never modifies visit.medicines/the prescription record.
 */
export interface BillItem {
  id: string;
  billId: string;
  medicineId: string;
  medicineName: string;
  quantity: number;
  isPack: boolean;
  pricePerUnit: number;
  lineTotal: number;
  source: "prescribed" | "pharmacy_added";
}

export interface AppSettings {
  clinicName: string;
  clinicAddress: string;
  clinicPhone: string;
  defaultConsultationFee: number;
  receiptFooter: string;
  /**
   * Master switch — defaults OFF (Addendum 12, A1). Admin turns it on only
   * after Twilio is actually configured. The actual wording sent is NOT
   * stored here and is NOT admin-editable: it's whichever Meta-approved
   * Twilio Content template TWILIO_CONTENT_SID_1H/_24H identifies. Changing
   * wording requires a newly approved template.
   */
  whatsappRemindersEnabled: boolean;
  /** 0-100. Ceiling on the pharmacy discount field (contract + mock + SQL all enforce it). Defaults to 100 (no extra ceiling) until the client decides a real limit. */
  maxDiscountPercent: number;
}

export type WhatsappReminderKind = "1h" | "24h";
/** "sending" = claimed by an in-flight run, not yet confirmed sent (Addendum 12, A2c). */
export type WhatsappReminderStatus = "pending" | "sending" | "sent" | "failed" | "cancelled";

export interface WhatsappReminder {
  id: string;
  visitId: string;
  patientId: string;
  kind: WhatsappReminderKind;
  status: WhatsappReminderStatus;
  scheduledFor: string;
  claimedAt?: string;
  sentAt?: string;
  errorMessage?: string;
  /** Twilio's message sid, recorded on a successful send (Addendum 13, 4c). Twilio accepting the
   * message for sending, not a delivery confirmation — status "sent" should be shown to staff as
   * "Accepted by Twilio". */
  twilioMessageSid?: string;
}

export interface AuditLogRow {
  id: string;
  actorId: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string;
  details?: unknown;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

export interface DataContract {
  // Auth
  getCurrentUser(): Promise<Result<UserProfile | null>>;
  signIn(username: string, password: string): Promise<Result<UserProfile>>;
  signOut(): Promise<Result<void>>;

  // Patients
  searchPatients(query: string, pagination?: PaginationParams): Promise<Result<Paginated<Patient | PharmacyPatientView>>>;
  getPatient(id: string): Promise<Result<Patient | PharmacyPatientView>>;
  updatePatient(id: string, input: Partial<Omit<Patient, "id" | "patientCode" | "createdAt">>): Promise<Result<Patient>>;
  getPatientVisitHistory(patientId: string, pagination?: PaginationParams): Promise<Result<Paginated<Visit>>>;

  // Visits
  registerPatientAndVisit(input: {
    fullName: string;
    phone: string;
    age?: number;
    gender?: "male" | "female" | "other";
    address?: string;
    doctorId: string;
    consultationFee: number;
  }): Promise<Result<{ patient: Patient; visit: Visit }>>;
  createVisitForPatient(patientId: string, doctorId: string, consultationFee: number): Promise<Result<Visit>>;
  getVisit(visitId: string): Promise<Result<Visit>>;
  getTodayVisits(pagination?: PaginationParams): Promise<Result<Paginated<Visit>>>;
  getDoctorQueue(doctorId: string): Promise<Result<Visit[]>>;
  startConsultation(visitId: string): Promise<Result<Visit>>;
  finishVisit(
    visitId: string,
    input: {
      vitals?: Record<string, number>;
      symptomIds: string[];
      diagnosisIds: string[];
      testIds: string[];
      medicines: Array<{ medicineId: string | null; customText: string | null; quantity: number; isPack: boolean; instructions?: string }>;
    },
  ): Promise<Result<Visit>>;
  updateConsultationFee(visitId: string, fee: number): Promise<Result<Visit>>;
  reopenVisit(visitId: string): Promise<Result<Visit>>;
  cancelVisit(visitId: string, reason: string): Promise<Result<Visit>>;
  reassignVisit(visitId: string, newDoctorId: string): Promise<Result<Visit>>;
  autosaveVisitDraft(
    visitId: string,
    partial: Partial<{
      vitals: Record<string, number>;
      symptomIds: string[];
      diagnosisIds: string[];
      testIds: string[];
      medicines: Array<{ medicineId: string | null; customText: string | null; quantity: number; isPack: boolean; instructions?: string }>;
    }>,
  ): Promise<Result<Visit>>;

  // Reception charges (Addendum 6/7/8)
  getChargesPendingVisits(pagination?: PaginationParams): Promise<Result<Paginated<Visit>>>;
  getVisitCharges(visitId: string): Promise<Result<ChargesSummary>>;
  saveVisitCharges(
    visitId: string,
    lines: Array<{ id?: string; lineType: ChargeLineType; description: string; amount?: number; testId?: string | null; customText?: string | null }>,
  ): Promise<Result<ChargesSummary>>;
  finalizeCharges(visitId: string): Promise<Result<{ visit: Visit; charges: ChargesSummary }>>;
  reopenCharges(visitId: string, reason: string): Promise<Result<{ visit: Visit; charges: ChargesSummary }>>;

  // Pharmacy / inventory
  getPharmacyQueue(): Promise<Result<Visit[]>>;
  dispenseVisit(
    visitId: string,
    lines: Array<{ visitMedicineId: string; quantity: number; isPack: boolean }>,
    addedLines?: Array<{ medicineId: string; quantity: number; isPack: boolean }>,
    discountPercent?: number,
  ): Promise<Result<{ visit: Visit; bill: Bill; billItems: BillItem[] }>>;
  getBillItems(billId: string): Promise<Result<BillItem[]>>;
  searchMedicines(query: string, pagination?: PaginationParams): Promise<Result<Paginated<Medicine>>>;
  stockIn(medicineId: string, quantity: number, isPack: boolean, pricePerUnit: number): Promise<Result<Medicine>>;
  adjustStock(medicineId: string, deltaBaseUnits: number, reason: string): Promise<Result<Medicine>>;

  // Lists (symptoms, diagnoses, tests, medicines metadata)
  getSymptoms(): Promise<Result<ListItem[]>>;
  getDiagnoses(): Promise<Result<ListItem[]>>;
  getTests(): Promise<Result<ListItem[]>>;
  getMedicinesList(pagination?: PaginationParams): Promise<Result<Paginated<Medicine>>>;
  createMedicine(input: { name: string; company?: string; unitsPerPack: number; pricePerUnit: number }): Promise<Result<Medicine>>;
  addListItem(listType: "symptom" | "diagnosis" | "test" | "medicine", name: string, pricePerTest?: number | null): Promise<Result<ListItem>>;
  renameListItem(listType: "symptom" | "diagnosis" | "test" | "medicine", id: string, name: string): Promise<Result<ListItem>>;
  updateTestPrice(id: string, pricePerTest: number | null): Promise<Result<ListItem>>;
  deactivateListItem(listType: "symptom" | "diagnosis" | "test" | "medicine", id: string): Promise<Result<void>>;

  // Settings
  getSettings(): Promise<Result<AppSettings>>;
  updateSettings(input: Partial<AppSettings>): Promise<Result<AppSettings>>;

  // Admin: users
  getUsers(pagination?: PaginationParams): Promise<Result<Paginated<UserProfile>>>;
  getActiveDoctors(): Promise<Result<Array<Pick<UserProfile, "id" | "fullName" | "designation">>>>;
  createUser(input: { username: string; fullName: string; role: Role; designation?: string; password: string }): Promise<Result<UserProfile>>;
  deactivateUser(userId: string): Promise<Result<void>>;
  reactivateUser(userId: string): Promise<Result<void>>;
  resetUserPassword(userId: string, newPassword: string): Promise<Result<void>>;
  changeUserRole(userId: string, role: Role): Promise<Result<UserProfile>>;

  // Admin: visits + audit
  getAllVisits(filters: { fromDate?: string; toDate?: string }, pagination?: PaginationParams): Promise<Result<Paginated<Visit>>>;
  getAuditLog(filters: { fromDate?: string; toDate?: string; actorId?: string }, pagination?: PaginationParams): Promise<Result<Paginated<AuditLogRow>>>;

  // Bills
  getBill(visitId: string): Promise<Result<Bill | null>>;

  // Admin: sales report
  getSalesReport(filters: { fromDate: string; toDate: string; groupBy: SalesReportGroupBy }): Promise<Result<SalesReport>>;

  // Admin: WhatsApp follow-up reminders
  getWhatsappReminders(filters: { fromDate?: string; toDate?: string }, pagination?: PaginationParams): Promise<Result<Paginated<WhatsappReminder>>>;
}
