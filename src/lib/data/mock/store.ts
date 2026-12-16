import type { AppSettings, AuditLogRow, Bill, BillItem, ListItem, Medicine, Patient, StoredVisit, UserProfile, VisitChargeLine, WhatsappReminder } from "@/lib/data/contract";
import symptomsJson from "./fixtures/symptoms.json";
import diagnosesJson from "./fixtures/diagnoses.json";
import clinicalSignsJson from "./fixtures/clinical_signs.json";
import { buildDemoMedicines, buildDemoPatients, buildDemoSettings, buildDemoTests, buildDemoUsers, buildDemoVisits } from "./demo-fixtures";

// Bumped each time MockState gains a field that old localStorage data would
// lack — v2 added visitCharges/receiptSequence, v3 added billItems (pharmacy
// can now add medicines at dispense time that the doctor didn't prescribe),
// v4 added whatsappReminders (1h/24h follow-up reminders scheduled at dispense).
const STORAGE_KEY = "smc_mock_store_v4";

export interface MockState {
  users: UserProfile[];
  passwords: Record<string, string>; // userId -> password, mock-only
  patients: Patient[];
  visits: StoredVisit[];
  medicines: Medicine[];
  symptoms: ListItem[];
  diagnoses: ListItem[];
  tests: ListItem[];
  clinicalSigns: ListItem[];
  bills: Bill[];
  billItems: BillItem[];
  billSequence: number;
  settings: AppSettings;
  auditLog: AuditLogRow[];
  patientSequence: number;
  visitCharges: VisitChargeLine[];
  receiptSequence: number;
  whatsappReminders: WhatsappReminder[];
}

function seedState(): MockState {
  const users = buildDemoUsers();
  const patients = buildDemoPatients();
  const medicines = buildDemoMedicines();
  const passwords: Record<string, string> = {
    "u-admin": "admin123",
    "u-reception": "reception123",
    "u-doctor1": "doctor123",
    "u-doctor2": "doctor123",
    "u-pharmacy": "pharmacy123",
  };

  const { visits, charges } = buildDemoVisits(patients, medicines);

  return {
    users,
    passwords,
    patients,
    visits,
    medicines,
    symptoms: symptomsJson as ListItem[],
    diagnoses: diagnosesJson as ListItem[],
    tests: buildDemoTests(),
    clinicalSigns: clinicalSignsJson as ListItem[],
    bills: [],
    billItems: [],
    billSequence: 1,
    settings: buildDemoSettings(),
    auditLog: [],
    patientSequence: patients.length + 1,
    visitCharges: charges,
    receiptSequence: 2, // v-demo-prescribed-1 already used R-000001
    whatsappReminders: [],
  };
}

let state: MockState = seedState();
let loadedFromStorage = false;

function loadFromStorage(): void {
  if (loadedFromStorage || typeof window === "undefined") return;
  loadedFromStorage = true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as MockState;
      // Guard against a shape that predates a since-added field (e.g. an old
      // STORAGE_KEY version read once during the migration window) — fall
      // back to the fresh seed rather than crash every read on that field.
      if (
        Array.isArray(parsed.visitCharges) &&
        typeof parsed.receiptSequence === "number" &&
        Array.isArray(parsed.billItems) &&
        Array.isArray(parsed.whatsappReminders)
      ) {
        state = parsed;
      }
    }
  } catch {
    // ignore corrupt storage, keep seeded state
  }
}

function persist(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // storage full or unavailable — demo data just won't survive a refresh
  }
}

export function getState(): MockState {
  loadFromStorage();
  return state;
}

export function mutateState(fn: (draft: MockState) => void): void {
  loadFromStorage();
  fn(state);
  persist();
}

export function resetDemoData(): void {
  state = seedState();
  persist();
}
