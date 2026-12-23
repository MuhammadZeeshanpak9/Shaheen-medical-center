import type { AppSettings, ListItem, Medicine, Patient, StoredVisit, UserProfile, VisitChargeLine } from "@/lib/data/contract";
import { normalizePkPhone } from "@/lib/phone";

/**
 * Demo-only credentials. Never referenced by any migration, seed script,
 * or real adapter — these exist only for NEXT_PUBLIC_DATA_MODE=mock.
 */
export const DEMO_CREDENTIALS: Record<string, { password: string; profile: Omit<UserProfile, "createdAt"> }> = {
  admin: { password: "admin123", profile: { id: "u-admin", username: "admin", fullName: "Admin User", role: "admin", isActive: true } },
  reception: { password: "reception123", profile: { id: "u-reception", username: "reception", fullName: "Rabia Khan", role: "receptionist", isActive: true } },
  doctor1: { password: "doctor123", profile: { id: "u-doctor1", username: "doctor1", fullName: "Dr. Imran Shaheen", role: "doctor", designation: "General Physician", isActive: true } },
  doctor2: { password: "doctor123", profile: { id: "u-doctor2", username: "doctor2", fullName: "Dr. Ayesha Malik", role: "doctor", designation: "Pediatrician", isActive: true } },
  pharmacy: { password: "pharmacy123", profile: { id: "u-pharmacy", username: "pharmacy", fullName: "Bilal Ahmed", role: "pharmacy", isActive: true } },
};

export function buildDemoUsers(): UserProfile[] {
  const now = new Date().toISOString();
  return Object.values(DEMO_CREDENTIALS).map((entry) => ({ ...entry.profile, createdAt: now }));
}

function patient(
  code: string,
  fullName: string,
  phoneDisplay: string,
  age: number,
  gender: "male" | "female" | "other",
  address: string,
): Patient {
  const normalized = normalizePkPhone(phoneDisplay);
  if (!normalized) throw new Error(`Bad demo phone fixture: ${phoneDisplay}`);
  return {
    id: `p-${code}`,
    patientCode: code,
    fullName,
    phone: normalized,
    phoneDisplay,
    age,
    gender,
    address,
    createdAt: new Date().toISOString(),
  };
}

export function buildDemoPatients(): Patient[] {
  return [
    patient("SMC-000001", "Ahmed Raza", "0300-1234567", 34, "male", "F-10, Islamabad"),
    patient("SMC-000002", "Fatima Raza", "0300-1234567", 29, "female", "F-10, Islamabad"), // shares phone with 000001
    patient("SMC-000003", "Zainab Raza", "0300-1234567", 8, "female", "F-10, Islamabad"), // shares phone with 000001/000002
    patient("SMC-000004", "Bilal Hussain", "051-2158025", 45, "male", "Satellite Town, Rawalpindi"), // landline
    patient("SMC-000005", "Sana Tariq", "0301-9876543", 27, "female", "G-11, Islamabad"),
    patient("SMC-000006", "Usman Farooq", "0333-4567890", 52, "male", "Bahria Town, Islamabad"),
    patient("SMC-000007", "Mariam Siddiqui", "0345-1112233", 19, "female", "DHA, Islamabad"),
    patient("SMC-000008", "Kamran Akhtar", "0312-5556677", 61, "male", "I-8, Islamabad"),
    patient("SMC-000009", "Hira Yousaf", "0302-7778899", 24, "female", "G-9, Islamabad"),
    patient("SMC-000010", "Tariq Mehmood", "0334-2223344", 39, "male", "F-7, Islamabad"),
    patient("SMC-000011", "Noor Fatima", "0321-6667788", 5, "female", "E-11, Islamabad"),
    patient("SMC-000012", "Shahid Iqbal", "051-8887766", 70, "male", "Chaklala, Rawalpindi"), // landline
  ];
}

export function buildDemoMedicines(): Medicine[] {
  const list: Array<[string, string, string, number, number, number]> = [
    ["MED001", "Panadol 500mg", "GSK", 10, 2.5, 500],
    ["MED002", "Augmentin 625mg", "GSK", 10, 25, 200],
    ["MED003", "Brufen 400mg", "Abbott", 10, 5, 300],
    ["MED004", "Flagyl 400mg", "Searle", 10, 4, 250],
    ["MED005", "Panadol CF", "GSK", 10, 6, 180],
    ["MED006", "Risek 20mg", "Getz Pharma", 14, 12, 140],
    ["MED007", "Calpol Syrup", "GSK", 1, 90, 60],
    ["MED008", "Amoxil 500mg", "GSK", 10, 8, 220],
    ["MED009", "Disprin", "Reckitt", 10, 1.5, 400],
    ["MED010", "Ventoline Inhaler", "GSK", 1, 350, 40],
    ["MED011", "Zincate Syrup", "Barrett Hodgson", 1, 120, 50],
    ["MED012", "Sinarest Tablet", "Centaur", 10, 3, 150],
    ["MED013", "Entamizole Syrup", "Searle", 1, 180, 30],
    ["MED014", "Rigix Tablet", "Hilton", 10, 10, 90],
    ["MED015", "Surbex-Z Capsule", "Abbott", 10, 15, 1], // deliberately low stock to exercise insufficient-stock path
  ];
  return list.map(([code, name, company, unitsPerPack, pricePerUnit, stockOnHand]) => ({
    id: `m-${code}`,
    code,
    name,
    company,
    unitsPerPack,
    pricePerUnit,
    stockOnHand,
    isActive: true,
  }));
}

export function buildDemoTests(): ListItem[] {
  const list: Array<[string, number | null]> = [
    ["CBC", 800],
    ["Blood Sugar Random", 300],
    ["Blood Sugar Fasting", 300],
    ["Urine Routine Examination", 400],
    ["Liver Function Test", 1500],
    ["Renal Function Test", 1200],
    ["Lipid Profile", 1800],
    ["Thyroid Profile (T3, T4, TSH)", 2500],
    ["Chest X-Ray", 1000],
    ["ECG", 600],
    ["Ultrasound Abdomen", 2000],
    ["HBA1c", 1800],
    ["Widal Test", 500],
    ["Dengue NS1", 1500],
    ["COVID-19 PCR", null], // deliberately unpriced, so reception must enter the amount manually
  ];
  return list.map(([name, pricePerTest], i) => ({
    id: `t-TEST${String(i + 1).padStart(3, "0")}`,
    code: `TEST${String(i + 1).padStart(3, "0")}`,
    name,
    isActive: true,
    pricePerTest,
  }));
}

export function buildDemoSettings(): AppSettings {
  return {
    clinicName: "Shaheen Medical Center",
    clinicAddress: "Street No. 9, Main VIP Road, near Inayatullah Masjid, Ghouri Town, Islamabad",
    clinicPhone: "051-2158025",
    defaultConsultationFee: 0,
    receiptFooter: "Thank you for visiting Shaheen Medical Center. Get well soon!",
    // Defaults OFF (Addendum 12, A1) — admin enables it only after Twilio is configured.
    whatsappRemindersEnabled: false,
    maxDiscountPercent: 100,
    walkinBillDefaultPrintFormat: "thermal",
    printLetterheadOnA4: true,
  };
}

/**
 * Two demo visits reach `prescribed` on first load:
 * - one with charges already finalized, so the pharmacy queue is never empty;
 * - one with charges NOT yet finalized, so reception's "Charges pending" tab is never empty.
 */
export function buildDemoVisits(patients: Patient[], medicines: Medicine[]): { visits: StoredVisit[]; charges: VisitChargeLine[] } {
  const finalizedPatient = patients[4]; // Sana Tariq
  const pendingPatient = patients[6]; // Mariam Siddiqui
  const med = medicines[0]; // Panadol 500mg

  const finalizedVisit: StoredVisit = {
    id: "v-demo-prescribed-1",
    patientId: finalizedPatient.id,
    doctorId: "u-doctor1",
    createdBy: "u-reception",
    status: "prescribed",
    consultationFee: 1500,
    vitals: { temperatureC: 38.2, pulseBpm: 92 },
    symptomIds: [],
    diagnosisIds: [],
    testIds: [],
    medicines: [
      {
        id: "vm-demo-1",
        medicineId: med.id,
        medicineName: med.name,
        customText: null,
        quantity: 10,
        isPack: false,
        instructions: "1 tablet twice daily after meals",
      },
    ],
    createdAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
    prescribedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    chargesFinalizedAt: new Date(Date.now() - 55 * 60_000).toISOString(),
    chargesFinalizedBy: "u-reception",
    receiptNumber: "R-000001",
    receiptRevision: 1,
  };

  const pendingVisit: StoredVisit = {
    id: "v-demo-prescribed-pending",
    patientId: pendingPatient.id,
    doctorId: "u-doctor2",
    createdBy: "u-reception",
    status: "prescribed",
    consultationFee: 1000,
    vitals: { temperatureC: 37.1, pulseBpm: 78 },
    symptomIds: [],
    diagnosisIds: [],
    testIds: ["t-TEST001"], // CBC, priced
    medicines: [],
    createdAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    prescribedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
  };

  const charges: VisitChargeLine[] = [
    {
      id: "vc-demo-1",
      visitId: finalizedVisit.id,
      lineType: "consultation",
      description: "Consultation",
      amount: 1500,
      testId: null,
      customText: null,
      sortOrder: 0,
    },
    {
      id: "vc-demo-2",
      visitId: pendingVisit.id,
      lineType: "consultation",
      description: "Consultation",
      amount: 1000,
      testId: null,
      customText: null,
      sortOrder: 0,
    },
    // Addendum 27: tests are billed at pharmacy, never at reception — no
    // 'test' visit_charges seed line for pendingVisit (a non-finalized
    // visit) any more. Its prescribed CBC test (t-TEST001, still in
    // testIds above) now shows up only via ChargesSummary.prescribedTestNames,
    // names-only, and gets billed when pharmacy dispenses this visit.
  ];

  return { visits: [finalizedVisit, pendingVisit], charges };
}
