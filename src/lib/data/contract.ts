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
  | "BILL_ALREADY_VOIDED"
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

/**
 * Role-scoped patient projection returned to a pharmacy caller — no
 * age/address/gender (Addendum 23, Amendment C adds `phone`; still no other
 * personal field, and the base `patients` table stays FORBIDDEN to pharmacy).
 */
export interface PharmacyPatientView {
  id: string;
  patientCode: string;
  fullName: string;
  phone: string;
}

export interface ListItem {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  /** Only meaningful for listType "test". Null means pharmacy must enter the amount when dispensing (Addendum 27 — tests are billed at pharmacy, not reception). */
  pricePerTest?: number | null;
}

/**
 * Addendum 27: a visit's prescribed tests as pharmacy may read them —
 * NEVER a direct visit_tests/visits table read (pharmacy has no base-table
 * SELECT access to either; see pharmacy_visit_tests's own migration
 * comment). testId doubles as this row's identity since visit_tests has a
 * composite primary key (visit_id, test_id), no own id column.
 */
export interface PharmacyVisitTestLine {
  testId: string;
  testName: string;
  listPrice: number | null;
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
  /**
   * Addendum 23, Amendment C: populated only for a pharmacy-role caller (via
   * `pharmacy_patient_view`, which now includes phone) — pharmacy may see the
   * patient's phone number, but never age/gender/address, which stay absent
   * from every pharmacy-facing read. Undefined for every other role/screen;
   * reception/doctor/admin already get phone via the separate `Patient`
   * fetch and must not rely on this field.
   */
  patientPhone?: string;
}

/**
 * Addendum 23, Stage 0c: a trimmed visit shape for LIST screens (Today's
 * visits, Charges pending, admin visits) that never feed a detail/consultation
 * form directly — unlike the doctor/pharmacy queues, which still return full
 * `Visit[]` because `ConsultationForm`/`DispenseForm` seed their editable state
 * directly from the selected queue item (see Addendum 23 Amendment H1). This
 * type deliberately omits vitals/symptomIds/diagnosisIds/testIds/medicines so
 * a list screen can never be mistaken for a safe source to pass into a detail
 * form — reaching for those fields here is a compile error, not a runtime risk.
 */
export type VisitListItem = Pick<
  Visit,
  | "id"
  | "patientId"
  | "patientName"
  | "patientCode"
  | "doctorId"
  | "createdBy"
  | "status"
  | "consultationFee"
  | "createdAt"
  | "prescribedAt"
  | "dispensedAt"
  | "cancelledAt"
  | "cancelReason"
  | "chargesFinalizedAt"
  | "chargesFinalizedBy"
  | "receiptNumber"
  | "receiptRevision"
>;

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
  /** Set once finalized (Addendum 17, A2a). Receipts show Total/Received/Pending only when pending > 0. */
  amountReceived?: number;
  pending?: number;
  /**
   * Addendum 27: names only, no prices — this visit's prescribed tests,
   * billed at pharmacy, never at reception. Deduplicated against any
   * legacy `lines` test entries (a pre-Addendum-27 finalized visit that
   * still has its own 'test' visit_charges rows) by testId, so a legacy
   * visit never double-lists the same test.
   */
  prescribedTestNames: string[];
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
  /**
   * Set at dispense time (Addendum 17, A2b); readable afterward via getBill
   * for pharmacy/admin only (undefined for every other role — reception
   * must never trigger get_visit_ledger_summary's own FORBIDDEN, so it
   * simply doesn't get these fields). Thermal receipt shows Total/
   * Received/Pending only when pending > 0 — must still never show
   * consultationFee/charges (Addendum 12/13).
   *
   * IMPORTANT (Addendum 22, item 5): these reflect THIS visit's own
   * receivable_entries rows as of billing time — a snapshot, NOT the
   * patient's current live outstanding balance. Once a medicine payment is
   * received via receiveMedicinePaymentForVisit/receivePendingPayment, that
   * payment settles the patient's whole medicine balance and is recorded
   * with no visit_id, so it will never retroactively change an existing
   * bill's `pending`/`amountReceived` here, even though it does reduce the
   * patient's live balance shown by getBalance/PendingBalanceBadge. Never
   * describe these fields as "current state" anywhere — label them
   * something like "pending at billing" in any UI that shows them.
   */
  amountReceived?: number;
  pending?: number;
}

export type SalesReportGroupBy = "day" | "week" | "month";

/** One row per period (Asia/Karachi calendar), counting only dispensed visits dispensed within that period. */
export interface SalesReportRow {
  /** "YYYY-MM-DD" for day, the Monday of the week for week, "YYYY-MM-01" for month. */
  periodStart: string;
  periodLabel: string;
  visitCount: number;
  receptionTotal: number;
  /** medicinesTotal + testsTotal — kept for backward compat; bills.medicine_total folds tests in too (Addendum 27). */
  medicineTotal: number;
  /**
   * Addendum 27: medicineTotal split by bill_items.kind, scoped strictly to
   * bill_type='visit' bills — NEVER includes a walk-in bill's own kind='test'
   * rows (those stay in walkinTotal below, completely separate). medicinesTotal
   * + testsTotal === medicineTotal for every row.
   */
  medicinesTotal: number;
  testsTotal: number;
  grandTotal: number;
  /** Walk-in bill revenue in this period — ALWAYS reported as a separate line from visit revenue (Addendum 11), never folded into grandTotal above. Active (non-voided) bills only. */
  walkinTotal: number;
}

export interface SalesReport {
  groupBy: SalesReportGroupBy;
  rows: SalesReportRow[];
  totals: { visitCount: number; receptionTotal: number; medicineTotal: number; medicinesTotal: number; testsTotal: number; grandTotal: number; walkinTotal: number };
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
  /** Null for a Stage-5/'service' line or an Addendum-27 'test' line — see `kind`. */
  medicineId: string | null;
  /** @deprecated Kept for backward compatibility — only correct for 'stock' rows. Use `displayName` instead, which is correct for every kind. */
  medicineName: string;
  quantity: number;
  isPack: boolean;
  pricePerUnit: number;
  lineTotal: number;
  source: "prescribed" | "pharmacy_added";
  /**
   * Addendum 23, Phase 2, Stage 5.3: 'stock' is a real-medicine line (same as
   * every bill_items row before this addendum); 'service' is a non-inventory
   * custom-text prescribed medicine, billed by quantity + a required
   * line-level price, with no stock movement. Addendum 27 adds 'test': a
   * doctor-prescribed test billed at pharmacy, quantity always 1, no stock
   * movement. Defaults to 'stock' for any row that predates this field
   * (every pre-Stage-5 bill_items row).
   */
  kind: "stock" | "service" | "test";
  /** Snapshot of the medicine/custom-text/test name at bill time — set for every row; redundant with medicineName for 'stock' rows, the only name available for 'service'/'test' rows. */
  lineName: string;
  /** Correct display name for every kind — always equal to lineName. Prefer this over medicineName, which is wrong for 'service'/'test' rows despite happening to also hold the right value today. */
  displayName: string;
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
  /** Which print layout a walk-in bill's primary "Save & Print" button opens (Addendum 11/14B). The other layout stays available as a secondary action. */
  walkinBillDefaultPrintFormat: "thermal" | "a4";
  /** Defaults ON (Addendum 15, item 6). When off, A4 print pages (prescription, reception receipt, walk-in bill) render the body only, with no clinic header/footer chrome. Thermal layouts are never affected either way. */
  printLetterheadOnA4: boolean;
}

// ---------------------------------------------------------------------------
// Walk-in bills (Addendum 11) + walk-in services catalog (Addendum 14A)
// ---------------------------------------------------------------------------

export type WalkinBillLineKind = "stock" | "test" | "service";

/** Admin-managed catalog a walk-in "Service" line can be drawn from (Addendum 14A). */
export interface WalkinServiceCatalogItem {
  id: string;
  name: string;
  defaultPrice: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/** One line of a walk-in bill, as read back (distinct from the input shape used to create a bill — see WalkinBillLineInput). */
export interface WalkinBillLine {
  id: string;
  kind: WalkinBillLineKind;
  medicineId: string | null;
  testId: string | null;
  serviceId: string | null;
  lineName: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

/** Input shape for one line when creating a walk-in bill. Price trust model: stock/test line
 * prices are always resolved server-side from medicines/tests (any client-sent price for those
 * kinds is ignored); a service line's unitPrice is always the price actually charged, whether it
 * started as a catalog service's prefilled default_price or was typed in for a custom line. */
export type WalkinBillLineInput =
  | { kind: "stock"; medicineId: string; quantity: number; isPack: boolean }
  /** unitPrice is optional (Addendum 15, item 3): omit to bill the test's master price
   * (tests.pricePerTest); send it to override. The server rejects the call with
   * VALIDATION_ERROR if the master price is null AND no override is sent — it never
   * silently bills Rs 0. Always send the price actually shown on screen when overriding,
   * so the displayed/saved/printed totals never diverge. */
  | { kind: "test"; testId: string; quantity: number; unitPrice?: number }
  | { kind: "service"; serviceId: string | null; lineName?: string; unitPrice: number; quantity: number };

export type WalkinBillStatus = "active" | "voided";

export interface WalkinBill {
  id: string;
  walkinBillCode: string;
  customerName: string;
  customerPhone?: string;
  customerPhoneDisplay?: string;
  discountPercent: number;
  discountAmount: number;
  subtotal: number;
  grandTotal: number;
  status: WalkinBillStatus;
  /** Who created the bill — derived from the walkin_bill_created audit_log row at read time (no dedicated served_by column; the audit trail already carries actor_id, see Override 2's reasoning). */
  servedByUsername?: string;
  createdAt: string;
  voidedAt?: string;
  voidReason?: string;
  /** Set at creation time (Addendum 17, A2c). Defaults to the full grandTotal unless a lesser amount was received; a pending walk-in balance requires a valid customerPhone (enforced server-side). */
  amountReceived?: number;
  pending?: number;
}

// ---------------------------------------------------------------------------
// Pending (partial) payments ledger (Addendum 17, Part A)
// ---------------------------------------------------------------------------

export type ReceivableScope = "charges" | "medicine" | "walkin";

export interface ReceivableBalance {
  scope: ReceivableScope;
  balance: number;
}

// Addendum 21: ledger summaries + admin receivables list, all derived
// server-side — the UI must never re-derive these figures from bill/visit
// fields.
export interface LedgerSummary {
  totalDue: number;
  totalPaid: number;
  totalWrittenOff: number;
  pending: number;
}

export interface ReceivableListRow {
  scope: ReceivableScope;
  displayName: string;
  balance: number;
  lastActivityAt: string;
  patientId?: string;
  customerPhone?: string;
}

// Addendum 23, Stage 2.2: reception's "Awaiting payment" list. Patient-level,
// scope 'charges' only — never 'medicine'/'walkin'.
export interface ChargesReceivableRow {
  patientId: string;
  patientName: string;
  patientCode: string;
  phoneDisplay: string;
  balance: number;
  lastVisitAt: string | null;
}

export interface ReceivableEntryRow {
  createdAt: string;
  entryType: "due" | "payment" | "writeoff";
  amount: number;
  note?: string;
  createdByName: string;
}

// Patient history for doctors (Addendum 17, Part B). Never carries fees,
// charges, bills, receipt numbers, or any payment field — by construction,
// not by a later filter (see get_patient_history's own comment).
export interface PatientHistoryMedicineLine {
  name: string;
  quantity: number;
  isPack: boolean;
  instructions?: string;
}

export interface PatientHistoryVisit {
  visitId: string;
  visitDate: string;
  doctorName: string;
  vitals: Record<string, unknown> | null;
  symptoms: string[];
  diagnoses: string[];
  medicines: PatientHistoryMedicineLine[];
  tests: string[];
}

// Addendum 23, Phase 2, Stage 4: a row in the doctor's "Seen patients" tab.
// Never carries any fee/charge/bill/receipt field — by construction, same
// invariant as PatientHistoryVisit.
export interface DoctorSeenPatient {
  patientId: string;
  patientCode: string;
  patientName: string;
  patientPhoneDisplay: string;
  doctorId: string;
  lastVisitAt: string;
  visitCount: number;
}

// Doctor statistics (Addendum 17, Part C). A visit counts once FINISHED
// (status prescribed/dispensed), bucketed by prescribedAt in Asia/Karachi;
// weeks start Monday, months are calendar months.
export type DoctorVisitStatsPeriod = "day" | "week" | "month";

export interface DoctorVisitStats {
  doctorId: string | null;
  periodVisits: number;
  periodUniquePatients: number;
  previousPeriodVisits: number;
  previousPeriodUniquePatients: number;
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

/**
 * Addendum 23, Phase 2, Stage 6: the readable audit log row — same identity
 * as `AuditLogRow` plus a server-resolved `entityDescription` (e.g. "Visit —
 * Ali Khan (SMC-000123)") so the UI never has to show a raw uuid as the
 * primary content of a row. `entityId`/`actorId` are still present for an
 * expandable "details" disclosure. The human label for `action` itself (e.g.
 * "Visit cancelled") is looked up client-side via `src/lib/audit-labels.ts`,
 * not returned by this row shape — it's a pure string->string lookup with no
 * need for a database round-trip.
 */
export interface AuditLogReadableRow extends AuditLogRow {
  entityDescription: string;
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
  /** Addendum 23, 0c: returns VisitListItem (no vitals/symptoms/diagnoses/tests/medicines) — this is a display-only list, never a detail-form data source. */
  getTodayVisits(pagination?: PaginationParams): Promise<Result<Paginated<VisitListItem>>>;
  getDoctorQueue(doctorId: string): Promise<Result<Visit[]>>;
  /** Moves a 'waiting' visit to 'in_consultation'. A repeat call on a visit already
   * 'in_consultation' for the SAME calling doctor is a successful no-op (Addendum 19) —
   * it returns the visit unchanged rather than INVALID_TRANSITION, since that status is
   * only reachable by having already called this function once. Any other status, or a
   * different doctor's visit, still fails as before (INVALID_TRANSITION / FORBIDDEN). */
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
  /** Addendum 23, 0c: returns VisitListItem — display-only, never a detail-form data source. */
  getChargesPendingVisits(pagination?: PaginationParams): Promise<Result<Paginated<VisitListItem>>>;
  getVisitCharges(visitId: string): Promise<Result<ChargesSummary>>;
  saveVisitCharges(
    visitId: string,
    lines: Array<{ id?: string; lineType: ChargeLineType; description: string; amount?: number; testId?: string | null; customText?: string | null }>,
  ): Promise<Result<ChargesSummary>>;
  /** amountReceived defaults to the full charges total when omitted (Addendum 17, A2a). */
  finalizeCharges(visitId: string, amountReceived?: number): Promise<Result<{ visit: Visit; charges: ChargesSummary }>>;
  reopenCharges(visitId: string, reason: string): Promise<Result<{ visit: Visit; charges: ChargesSummary }>>;

  // Pharmacy / inventory
  getPharmacyQueue(): Promise<Result<Visit[]>>;
  /**
   * amountReceived defaults to the full medicineTotal (after discount) when
   * omitted (Addendum 17, A2b).
   *
   * Addendum 23, Phase 2, Stage 5: a `lines` entry may carry an optional
   * `unitPrice` — pharmacy's per-line override of the medicine's own list
   * price (>= 0, at most 2 decimals, at most 10x the list price; omitted =
   * byte-for-byte the pre-Stage-5 behavior). A `lines` entry whose
   * `visitMedicineId` refers to a custom-text (non-inventory) prescribed
   * medicine instead carries a required `price` (a positive, at-most-2-
   * decimal, per-LINE price — not per base unit, since a custom line has no
   * medicine to define a base unit) and no `isPack`/`unitPrice`; omitting
   * `price` for such a line leaves it excluded from the bill, unchanged from
   * today's behavior. `addedLines` entries may also carry `unitPrice`, same
   * rules, since a pharmacy-added medicine is always a real inventory item.
   *
   * Addendum 27: `testLines` bills this visit's doctor-prescribed tests on
   * the SAME bill as medicines. Each entry is `{ testId, unitPrice? }` —
   * `unitPrice` omitted uses the test's own list price; if neither a list
   * price nor an override exists, that test is silently skipped (not
   * billed, no error) and recorded in the `visit_dispensed` audit row's
   * `testsNotBilled`. A `testId` not prescribed for this visit, or
   * duplicated, is rejected.
   *
   * Addendum 28: a prescribed test simply omitted from `testLines` is not
   * billed and is recorded in the audit row's `testsRemoved` — the doctor's
   * own prescribed-test record is never touched by this call either way. A
   * `testId` NOT prescribed for this visit is now accepted when the entry
   * also carries `added: true` and the test exists and is active (billed
   * with `bill_items.source = 'pharmacy_added'`, recorded in the audit
   * row's `testsAdded`); otherwise it is still rejected. An `added: true`
   * flag on a testId that IS prescribed is ignored (treated as prescribed).
   */
  dispenseVisit(
    visitId: string,
    lines: Array<{ visitMedicineId: string; quantity: number; isPack: boolean; unitPrice?: number; price?: number }>,
    addedLines?: Array<{ medicineId: string; quantity: number; isPack: boolean; unitPrice?: number }>,
    discountPercent?: number,
    amountReceived?: number,
    testLines?: Array<{ testId: string; unitPrice?: number; added?: boolean }>,
  ): Promise<Result<{ visit: Visit; bill: Bill; billItems: BillItem[] }>>;
  getBillItems(billId: string): Promise<Result<BillItem[]>>;
  /**
   * Addendum 27: this visit's doctor-prescribed tests, for pharmacy to
   * price and bill at dispense time. Pharmacy-role callers must never fall
   * back to a direct `visit_tests`/`visits` read — pharmacy has no
   * base-table SELECT access to either (see `pharmacy_visit_tests`'s own
   * migration comment); the Supabase adapter must call the RPC only.
   */
  getPharmacyVisitTests(visitId: string): Promise<Result<PharmacyVisitTestLine[]>>;
  searchMedicines(query: string, pagination?: PaginationParams): Promise<Result<Paginated<Medicine>>>;
  stockIn(medicineId: string, quantity: number, isPack: boolean, pricePerUnit: number): Promise<Result<Medicine>>;
  adjustStock(medicineId: string, deltaBaseUnits: number, reason: string): Promise<Result<Medicine>>;

  // Lists (symptoms, diagnoses, tests, medicines metadata)
  getSymptoms(): Promise<Result<ListItem[]>>;
  getDiagnoses(): Promise<Result<ListItem[]>>;
  getTests(): Promise<Result<ListItem[]>>;
  /**
   * Addendum 27: for callers that only need to let someone pick/view which
   * tests exist — never the price. The Supabase implementation selects
   * explicit columns excluding `price_per_test`, so the network response
   * itself never carries the price (not just a type-level omission). Use
   * this instead of `getTests()` in the doctor's ConsultationForm,
   * reception's VisitDetailsPanel, and the prescription print page — every
   * other caller (admin Lists, the walk-in bill form) genuinely needs the
   * price and must stay on `getTests()`.
   */
  getTestsForOrdering(): Promise<Result<ListItem[]>>;
  getMedicinesList(pagination?: PaginationParams): Promise<Result<Paginated<Medicine>>>;
  createMedicine(input: { name: string; company?: string; unitsPerPack: number; pricePerUnit: number }): Promise<Result<Medicine>>;
  addListItem(listType: "symptom" | "diagnosis" | "test" | "medicine", name: string, pricePerTest?: number | null): Promise<Result<ListItem>>;
  renameListItem(listType: "symptom" | "diagnosis" | "test" | "medicine", id: string, name: string): Promise<Result<ListItem>>;
  updateTestPrice(id: string, pricePerTest: number | null): Promise<Result<ListItem>>;
  deactivateListItem(listType: "symptom" | "diagnosis" | "test" | "medicine", id: string): Promise<Result<void>>;

  /**
   * Addendum 23, Stage 1.5/D: admin-only CSV batch update of medicine pack
   * sizes/prices. Rows are pre-validated client-side (shared CsvImportTool);
   * the server re-validates and applies transactionally, all-or-nothing.
   * Unknown codes are rejected (never creates a medicine). A row with
   * unitsPerPack/pricePerUnit left undefined means "leave that field
   * unchanged." Never touches stock_on_hand.
   */
  updateMedicinePackSizes(
    rows: Array<{ code: string; unitsPerPack?: number; pricePerUnit?: number }>,
  ): Promise<Result<{ updated: Array<{ code: string; name: string }>; rejected: Array<{ code: string; reason: string }> }>>;

  /**
   * Amendment F: admin-only CSV batch import for the `tests` list. Rows are
   * pre-validated client-side (shared CsvImportTool); the server
   * re-validates and applies transactionally, all-or-nothing. A row matches
   * an existing test by code if given, else by case-insensitive trimmed
   * name; a match's price updates only if the row gives a different price;
   * a non-match inserts with a generated TEST#### code (0010's numbering).
   * Never deletes/deactivates an existing test.
   */
  importTests(
    rows: Array<{ name: string; code?: string; pricePerTest?: number }>,
  ): Promise<
    Result<
      Array<{
        outcome: "inserted" | "price_changed" | "unchanged";
        code: string;
        name: string;
        oldPrice: number | null;
        newPrice: number | null;
      }>
    >
  >;

  // Settings
  getSettings(): Promise<Result<AppSettings>>;
  updateSettings(input: Partial<AppSettings>): Promise<Result<AppSettings>>;

  // Admin: users
  getUsers(pagination?: PaginationParams): Promise<Result<Paginated<UserProfile>>>;
  getActiveDoctors(): Promise<Result<Array<Pick<UserProfile, "id" | "fullName" | "designation">>>>;
  /**
   * Addendum 23, Stage 1.1/Amendment G5: includes inactive doctors too, so a
   * visit assigned to a since-deactivated doctor still resolves to a name
   * instead of "-". Use this for displaying a doctor's name on an EXISTING
   * visit; use `getActiveDoctors` for a doctor-selection dropdown.
   */
  getAllDoctors(): Promise<Result<Array<Pick<UserProfile, "id" | "fullName" | "designation"> & { isActive: boolean }>>>;
  createUser(input: { username: string; fullName: string; role: Role; designation?: string; password: string }): Promise<Result<UserProfile>>;
  deactivateUser(userId: string): Promise<Result<void>>;
  reactivateUser(userId: string): Promise<Result<void>>;
  resetUserPassword(userId: string, newPassword: string): Promise<Result<void>>;
  changeUserRole(userId: string, role: Role): Promise<Result<UserProfile>>;

  // Admin: visits + audit
  /** Addendum 23, 0c: returns VisitListItem — display-only, never a detail-form data source. */
  getAllVisits(filters: { fromDate?: string; toDate?: string }, pagination?: PaginationParams): Promise<Result<Paginated<VisitListItem>>>;
  getAuditLog(filters: { fromDate?: string; toDate?: string; actorId?: string }, pagination?: PaginationParams): Promise<Result<Paginated<AuditLogRow>>>;
  /** Addendum 23, Phase 2, Stage 6: admin-only. Server-resolved entity descriptions, never a raw uuid in the primary view. Filters are all optional; limit is capped at 200 server-side. */
  listAuditLogReadable(filters?: { fromDate?: string; toDate?: string; actorId?: string; action?: string }, limit?: number): Promise<Result<AuditLogReadableRow[]>>;

  // Bills
  getBill(visitId: string): Promise<Result<Bill | null>>;

  // Admin: sales report
  getSalesReport(filters: { fromDate: string; toDate: string; groupBy: SalesReportGroupBy }): Promise<Result<SalesReport>>;

  // Admin: WhatsApp follow-up reminders
  getWhatsappReminders(filters: { fromDate?: string; toDate?: string }, pagination?: PaginationParams): Promise<Result<Paginated<WhatsappReminder>>>;

  // Walk-in bills (Addendum 11) — pharmacy/admin only, no visit/patient/doctor involved.
  /** amountReceived defaults to the full total (after discount) when omitted (Addendum 17, A2c). A pending balance (received < total) requires a valid customerPhone. */
  createWalkinBill(input: {
    customerName: string;
    customerPhone?: string;
    discountPercent: number;
    idempotencyKey: string;
    lines: WalkinBillLineInput[];
    amountReceived?: number;
  }): Promise<Result<{ bill: WalkinBill; items: WalkinBillLine[] }>>;
  listWalkinBills(filters: { fromDate?: string; toDate?: string; search?: string }, pagination?: PaginationParams): Promise<Result<Paginated<WalkinBill>>>;
  getWalkinBill(billId: string): Promise<Result<{ bill: WalkinBill; items: WalkinBillLine[] }>>;
  voidWalkinBill(billId: string, reason: string): Promise<Result<WalkinBill>>;

  // Pending (partial) payments ledger (Addendum 17, Part A) — role-scoped per
  // Part A3: reception reads charges+medicine (receives charges only);
  // pharmacy reads+receives medicine (by patientId) + walkin (by customerPhone);
  // admin all scopes; doctor FORBIDDEN entirely.
  getBalance(identity: { patientId: string } | { customerPhone: string }): Promise<Result<ReceivableBalance[]>>;
  receivePendingPayment(input: {
    scope: ReceivableScope;
    amount: number;
    idempotencyKey: string;
    identity: { patientId: string } | { customerPhone: string };
    note?: string;
  }): Promise<Result<{ entryId: string; newBalance: number }>>;
  /** Admin only. reason must be >= 5 characters trimmed. */
  writeOffPending(input: {
    scope: ReceivableScope;
    amount: number;
    reason: string;
    identity: { patientId: string } | { customerPhone: string };
  }): Promise<Result<{ entryId: string; newBalance: number }>>;

  // Addendum 21: pharmacy-safe medicine-scope balance/payment for a specific
  // visit — never takes or returns a patientId/phone, so the pharmacy
  // browser never needs to hold one. Pharmacy/admin only.
  getVisitMedicineBalance(visitId: string): Promise<Result<number>>;
  receiveMedicinePaymentForVisit(input: { visitId: string; amount: number; idempotencyKey: string; note?: string }): Promise<Result<{ entryId: string; newBalance: number }>>;

  // Addendum 21: ledger summaries for receipts/print pages — never re-derive
  // these figures client-side from bill/visit fields.
  getVisitLedgerSummary(visitId: string, scope: "charges" | "medicine"): Promise<Result<LedgerSummary>>;
  getWalkinLedgerSummary(billId: string): Promise<Result<LedgerSummary>>;

  // Addendum 21: admin-only receivables list + per-identity entry history.
  // No table grant/RLS policy exists on receivable_entries itself — these
  // two functions are the only read path.
  listReceivables(): Promise<Result<ReceivableListRow[]>>;
  listReceivableEntries(scope: ReceivableScope, identity: { patientId: string } | { customerPhone: string }): Promise<Result<ReceivableEntryRow[]>>;

  // Addendum 23, Stage 2.2: reception+admin, 'charges' scope only, limit 200.
  listChargesReceivables(): Promise<Result<ChargesReceivableRow[]>>;

  // Patient history for doctors (Addendum 17, Part B) — doctor (any doctor,
  // cross-doctor) and admin only; FORBIDDEN for reception/pharmacy. Finished
  // visits only (prescribed/dispensed); never fees, charges, bills, receipt
  // numbers, or any payment field.
  getPatientHistory(patientId: string, limit?: number, before?: string): Promise<Result<PatientHistoryVisit[]>>;

  // Writes exactly one audit_log 'patient_history_viewed' row — the caller
  // (UI) must call this once per panel OPEN, never per pagination/"show
  // more" step (those only call getPatientHistory above).
  markPatientHistoryViewed(patientId: string): Promise<Result<void>>;

  // Addendum 23, Phase 2, Stage 4: the doctor portal's "Seen patients" tab —
  // doctor sees only their OWN seen patients (never another doctor's, even
  // if a doctorId is passed); admin may pass any doctorId, or omit it for
  // every doctor's seen patients combined. FORBIDDEN for reception/pharmacy.
  listDoctorSeenPatients(doctorId?: string): Promise<Result<DoctorSeenPatient[]>>;

  // Doctor statistics (Addendum 17, Part C) — doctor sees own numbers only;
  // admin may pass any doctorId (or omit it for a clinic-wide total).
  getDoctorVisitStats(period: DoctorVisitStatsPeriod, doctorId?: string): Promise<Result<DoctorVisitStats>>;

  // Walk-in services catalog (Addendum 14A) — admin writes, pharmacy+admin read active.
  getWalkinServices(includeInactive?: boolean): Promise<Result<WalkinServiceCatalogItem[]>>;
  createWalkinService(name: string, defaultPrice: number): Promise<Result<WalkinServiceCatalogItem>>;
  renameWalkinService(id: string, name: string): Promise<Result<WalkinServiceCatalogItem>>;
  repriceWalkinService(id: string, newPrice: number): Promise<Result<WalkinServiceCatalogItem>>;
  deactivateWalkinService(id: string): Promise<Result<void>>;
  reactivateWalkinService(id: string): Promise<Result<void>>;
}
