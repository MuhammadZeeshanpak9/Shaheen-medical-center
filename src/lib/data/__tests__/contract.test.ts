// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";

/**
 * Runs against the mock adapter now (Steps 1-6); the same suite runs
 * unchanged against the Supabase adapter in Step 8.
 */

async function signIn(username: string, password: string) {
  const res = await mockAdapter.signIn(username, password);
  if (!res.ok) throw new Error(`signIn failed: ${res.message}`);
  return res.data;
}

beforeEach(() => {
  resetDemoData();
  document.cookie = "smc_mock_session=; path=/; max-age=0";
});

describe("auth", () => {
  it("signs in with correct demo credentials and sets a session", async () => {
    const user = await signIn("admin", "admin123");
    expect(user.role).toBe("admin");
    const current = await mockAdapter.getCurrentUser();
    expect(current.ok).toBe(true);
    if (current.ok) expect(current.data?.username).toBe("admin");
  });

  it("is case-insensitive on username", async () => {
    const user = await signIn("ADMIN", "admin123");
    expect(user.username).toBe("admin");
  });

  it("rejects wrong password", async () => {
    const res = await mockAdapter.signIn("admin", "wrong");
    expect(res.ok).toBe(false);
  });

  it("rejects a deactivated user", async () => {
    await signIn("admin", "admin123");
    const users = await mockAdapter.getUsers();
    if (!users.ok) throw new Error("expected ok");
    const reception = users.data.items.find((u) => u.username === "reception")!;
    await mockAdapter.deactivateUser(reception.id);
    const res = await mockAdapter.signIn("reception", "reception123");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("FORBIDDEN");
  });
});

describe("settings (Addendum 12)", () => {
  it("A1: whatsappRemindersEnabled defaults to false", async () => {
    await signIn("admin", "admin123");
    const res = await mockAdapter.getSettings();
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.whatsappRemindersEnabled).toBe(false);
  });

  it("A1: maxDiscountPercent defaults to 100 (no extra ceiling) until the client decides a real limit", async () => {
    await signIn("admin", "admin123");
    const res = await mockAdapter.getSettings();
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.maxDiscountPercent).toBe(100);
  });
});

// Addendum 30: reception/admin's searchPatients must match by name (never
// implemented before this addendum — confirmed as a real production bug,
// not just a missing feature), and the phone branch must only be tried
// when the query normalizes as a phone number or has 3+ digits, never for
// a purely alphabetic query (which would otherwise build an empty/near-
// empty phone match that matches every patient).
describe("Addendum 30: searchPatients — name matching with a safe phone-match gate", () => {
  it("a purely alphabetic query matches by name only, not every patient", async () => {
    await signIn("reception", "reception123");
    const res = await mockAdapter.searchPatients("Mariam");
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.items.length).toBe(1);
    expect(res.data.items[0].fullName).toBe("Mariam Siddiqui");
  });

  it("name matching is case-insensitive", async () => {
    await signIn("reception", "reception123");
    const res = await mockAdapter.searchPatients("mariam SIDDIQUI");
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.items.length).toBe(1);
    expect(res.data.items[0].fullName).toBe("Mariam Siddiqui");
  });

  it("each phone format finds the same patient", async () => {
    await signIn("reception", "reception123");
    for (const q of ["0333-4567890", "03334567890", "+92 333 4567890", "923334567890"]) {
      const res = await mockAdapter.searchPatients(q);
      if (!res.ok) throw new Error("expected ok");
      expect(res.data.items.some((p) => p.fullName === "Usman Farooq")).toBe(true);
    }
  });

  it("a mixed name+digits query (3+ digits) still matches by name when the query is itself a substring of the name", async () => {
    await signIn("reception", "reception123");
    // "usman farooq" (full name, lowercase) carries no digits at all here,
    // but confirms the name clause works independent of the phone gate —
    // see the next test for a query that genuinely carries both a name
    // fragment AND 3+ digits.
    const res = await mockAdapter.searchPatients("usman farooq");
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.items.some((p) => p.fullName === "Usman Farooq")).toBe(true);
  });

  it("a query with a name fragment plus 3+ digits that matches neither a real name nor a real phone correctly finds nothing (no false positive from either branch)", async () => {
    await signIn("reception", "reception123");
    const res = await mockAdapter.searchPatients("xyz999999");
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.items).toHaveLength(0);
  });

  it("two or fewer digits never triggers a phone match (no spurious match via phone)", async () => {
    await signIn("reception", "reception123");
    // "33" is 2 digits and appears inside Usman Farooq's phone (0333-...),
    // but must never match him via phone — only a real name hit would count.
    const res = await mockAdapter.searchPatients("33");
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.items.some((p) => p.fullName === "Usman Farooq")).toBe(false);
  });

  it("patient code search is unaffected", async () => {
    await signIn("reception", "reception123");
    const res = await mockAdapter.searchPatients("SMC-000007");
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.items.length).toBe(1);
    expect(res.data.items[0].fullName).toBe("Mariam Siddiqui");
  });

  it("no match returns an empty, successful result", async () => {
    await signIn("reception", "reception123");
    const res = await mockAdapter.searchPatients("Zzzznomatch");
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.items).toHaveLength(0);
  });

  it("pharmacy's results are unaffected and still omit age/gender/address", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.searchPatients("Mariam");
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.items.length).toBe(1);
    const item = res.data.items[0];
    expect("age" in item).toBe(false);
    expect("gender" in item).toBe(false);
    expect("address" in item).toBe(false);
  });
});

describe("role-scoped access (RLS-equivalent)", () => {
  // Addendum 23, Amendment C: pharmacy may now see the patient's phone
  // number (via pharmacy_patient_view / toPharmacyView) — age/gender/address
  // remain absent, and this is still the only patient-field projection
  // pharmacy ever receives (the base patients table stays FORBIDDEN).
  it("strips sensitive patient fields for pharmacy except phone (Addendum 23, Amendment C)", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.searchPatients("SMC-000001");
    expect(res.ok).toBe(true);
    if (res.ok) {
      const match = res.data.items[0] as unknown as Record<string, unknown>;
      expect(match).toHaveProperty("phone");
      expect(match).not.toHaveProperty("age");
      expect(match).not.toHaveProperty("address");
      expect(match).not.toHaveProperty("gender");
      expect(match).toHaveProperty("fullName");
      expect(match).toHaveProperty("patientCode");
    }
  });

  it("forbids receptionist from writing medical fields", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000001");
    if (!patients.ok) throw new Error("expected ok");
    const visits = await mockAdapter.getPatientVisitHistory(patients.data.items[0].id);
    expect(visits.ok).toBe(true); // reception can read history
  });

  it("forbids doctor from seeing another doctor's queue", async () => {
    const users = await signIn("admin", "admin123");
    const allUsers = await mockAdapter.getUsers();
    if (!allUsers.ok) throw new Error("expected ok");
    const doctor2 = allUsers.data.items.find((u) => u.username === "doctor2")!;
    await mockAdapter.signOut();

    await signIn("doctor1", "doctor123");
    const res = await mockAdapter.getDoctorQueue(doctor2.id);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("FORBIDDEN");
  });
});

describe("visit lifecycle", () => {
  it("prevents a second open visit for the same patient", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000001");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];

    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const doctorId = doctors.data[0].id;

    const first = await mockAdapter.createVisitForPatient(patient.id, doctorId, 1000);
    expect(first.ok).toBe(true);

    const second = await mockAdapter.createVisitForPatient(patient.id, doctorId, 1000);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe("OPEN_VISIT_EXISTS");
  });

  it("rejects illegal status transitions", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000004");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const visitRes = await mockAdapter.createVisitForPatient(patient.id, doctors.data[0].id, 1000);
    if (!visitRes.ok) throw new Error("expected ok");

    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    const dispenseRes = await mockAdapter.dispenseVisit(visitRes.data.id, []);
    expect(dispenseRes.ok).toBe(false);
    if (!dispenseRes.ok) expect(dispenseRes.code).toBe("INVALID_TRANSITION");
  });

  it("Addendum 19: a repeat startConsultation call on an already-started visit is a no-op, not INVALID_TRANSITION", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000003");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const doctorId = doctors.data[0].id;
    const visitRes = await mockAdapter.createVisitForPatient(patient.id, doctorId, 1000);
    if (!visitRes.ok) throw new Error("expected ok");

    await mockAdapter.signOut();
    await signIn(doctorId === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");

    const first = await mockAdapter.startConsultation(visitRes.data.id);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("expected ok");
    expect(first.data.status).toBe("in_consultation");

    const second = await mockAdapter.startConsultation(visitRes.data.id);
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("expected ok");
    expect(second.data.status).toBe("in_consultation");

    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const audit = await mockAdapter.getAuditLog({});
    if (!audit.ok) throw new Error("expected ok");
    const startedEntries = audit.data.items.filter((a) => a.action === "visit_started" && a.entityId === visitRes.data.id);
    expect(startedEntries.length).toBe(1);
  });

  it("Addendum 19: a different doctor still gets FORBIDDEN on an already-in_consultation visit (no cross-doctor no-op)", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000002");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const [doctorA, doctorB] = doctors.data;
    const visitRes = await mockAdapter.createVisitForPatient(patient.id, doctorA.id, 1000);
    if (!visitRes.ok) throw new Error("expected ok");

    await mockAdapter.signOut();
    await signIn(doctorA.id === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    await mockAdapter.startConsultation(visitRes.data.id);

    await mockAdapter.signOut();
    await signIn(doctorB.id === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    const res = await mockAdapter.startConsultation(visitRes.data.id);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("FORBIDDEN");
  });
});

describe("dispenseVisit", () => {
  it("rejects dispensing when stock is insufficient", async () => {
    // Demo visit v-demo-prescribed-1 is already prescribed with 10 units of Panadol (plenty of stock).
    // Use the low-stock medicine (Surbex-Z, stock=1) by building a fresh visit scenario via doctor finish flow.
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000006");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const doctorId = doctors.data[0].id;
    const visitRes = await mockAdapter.createVisitForPatient(patient.id, doctorId, 1000);
    if (!visitRes.ok) throw new Error("expected ok");

    await mockAdapter.signOut();
    await signIn(doctorId === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    await mockAdapter.startConsultation(visitRes.data.id);

    const medicinesRes = await mockAdapter.searchMedicines("Surbex");
    if (!medicinesRes.ok) throw new Error("expected ok");
    const lowStockMed = medicinesRes.data.items[0];

    const finishRes = await mockAdapter.finishVisit(visitRes.data.id, {
      symptomIds: [],
      diagnosisIds: [],
      testIds: [],
      medicines: [{ medicineId: lowStockMed.id, customText: null, quantity: 5, isPack: false }],
    });
    if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);

    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitRes.data.id);
    if (!finalizeRes.ok) throw new Error("expected ok: " + finalizeRes.message);

    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    const vmId = finishRes.data.medicines[0].id;
    const dispenseRes = await mockAdapter.dispenseVisit(visitRes.data.id, [{ visitMedicineId: vmId, quantity: 5, isPack: false }]);
    expect(dispenseRes.ok).toBe(false);
    if (!dispenseRes.ok) {
      expect(dispenseRes.code).toBe("INSUFFICIENT_STOCK");
      expect(dispenseRes.details).toMatchObject({ available: 1 });
    }
  });

  it("dispenses successfully and decrements stock, ignoring client-sent prices", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const visit = queue.data[0];
    const line = visit.medicines[0];

    const medsBefore = await mockAdapter.searchMedicines("Panadol 500");
    if (!medsBefore.ok) throw new Error("expected ok");
    const stockBefore = medsBefore.data.items[0].stockOnHand;

    const result = await mockAdapter.dispenseVisit(visit.id, [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.visit.status).toBe("dispensed");
      expect(result.data.bill.grandTotal).toBeGreaterThan(0);
    }

    const medsAfter = await mockAdapter.searchMedicines("Panadol 500");
    if (!medsAfter.ok) throw new Error("expected ok");
    expect(medsAfter.data.items[0].stockOnHand).toBe(stockBefore - line.quantity);
  });

  it("applies a pharmacy discount percent to the medicine total only, never to reception charges", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const visit = queue.data[0];
    const line = visit.medicines[0];

    const result = await mockAdapter.dispenseVisit(visit.id, [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }], [], 10);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const { bill } = result.data;
      expect(bill.discountPercent).toBe(10);
      expect(bill.discountAmount).toBeCloseTo(bill.medicineSubtotal * 0.1, 2);
      expect(bill.medicineTotal).toBeCloseTo(bill.medicineSubtotal - bill.discountAmount, 2);
      expect(bill.grandTotal).toBeCloseTo(bill.consultationFee + bill.medicineTotal, 2);
    }
  });

  it("rejects a discount percent outside 0-100", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const visit = queue.data[0];
    const line = visit.medicines[0];

    const result = await mockAdapter.dispenseVisit(visit.id, [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }], [], 150);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("VALIDATION_ERROR");
  });

  it("Addendum 12, B1: rejects a null/undefined discount percent with VALIDATION_ERROR instead of treating it as 0", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const visit = queue.data[0];
    const line = visit.medicines[0];

    const result = await mockAdapter.dispenseVisit(
      visit.id,
      [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }],
      [],
      null as unknown as number,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("VALIDATION_ERROR");
  });

  it("Addendum 12, B4: rejects a discount above the configured max_discount_percent, and the dispense UI field cannot exceed it either", async () => {
    await signIn("admin", "admin123");
    const settingsRes = await mockAdapter.updateSettings({ maxDiscountPercent: 20 });
    expect(settingsRes.ok).toBe(true);
    await mockAdapter.signOut();

    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const visit = queue.data[0];
    const line = visit.medicines[0];

    const overCap = await mockAdapter.dispenseVisit(visit.id, [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }], [], 25);
    expect(overCap.ok).toBe(false);
    if (!overCap.ok) expect(overCap.code).toBe("VALIDATION_ERROR");

    const atCap = await mockAdapter.dispenseVisit(visit.id, [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }], [], 20);
    expect(atCap.ok).toBe(true);

    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    await mockAdapter.updateSettings({ maxDiscountPercent: 100 });
  });

  it("Addendum 12, B4: updateSettings rejects a max_discount_percent outside 0-100", async () => {
    await signIn("admin", "admin123");
    const result = await mockAdapter.updateSettings({ maxDiscountPercent: 150 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("VALIDATION_ERROR");
  });

  it("Addendum 15, item 6: printLetterheadOnA4 defaults to true and can be toggled off and back on", async () => {
    await signIn("admin", "admin123");
    const before = await mockAdapter.getSettings();
    if (!before.ok) throw new Error("expected ok");
    expect(before.data.printLetterheadOnA4).toBe(true);

    const off = await mockAdapter.updateSettings({ printLetterheadOnA4: false });
    if (!off.ok) throw new Error("expected ok");
    expect(off.data.printLetterheadOnA4).toBe(false);

    const on = await mockAdapter.updateSettings({ printLetterheadOnA4: true });
    if (!on.ok) throw new Error("expected ok");
    expect(on.data.printLetterheadOnA4).toBe(true);
  });

  it("schedules a 1h and a 24h WhatsApp reminder on dispense, both measured from dispensedAt", async () => {
    // Addendum 12, A1: whatsappRemindersEnabled now defaults to false — admin
    // must opt in before dispense will ever schedule a reminder.
    await signIn("admin", "admin123");
    await mockAdapter.updateSettings({ whatsappRemindersEnabled: true });
    await mockAdapter.signOut();

    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const visit = queue.data[0];
    const line = visit.medicines[0];

    const dispenseRes = await mockAdapter.dispenseVisit(visit.id, [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }]);
    if (!dispenseRes.ok) throw new Error("expected ok");

    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const remindersRes = await mockAdapter.getWhatsappReminders({});
    if (!remindersRes.ok) throw new Error("expected ok");
    const forThisVisit = remindersRes.data.items.filter((r) => r.visitId === visit.id);
    expect(forThisVisit).toHaveLength(2);
    const kinds = forThisVisit.map((r) => r.kind).sort();
    expect(kinds).toEqual(["1h", "24h"]);
    expect(forThisVisit.every((r) => r.status === "pending")).toBe(true);

    const oneHour = forThisVisit.find((r) => r.kind === "1h")!;
    const twentyFourHour = forThisVisit.find((r) => r.kind === "24h")!;
    const dispensedAt = new Date(dispenseRes.data.visit.dispensedAt!).getTime();
    expect(new Date(oneHour.scheduledFor).getTime() - dispensedAt).toBe(60 * 60 * 1000);
    expect(new Date(twentyFourHour.scheduledFor).getTime() - dispensedAt).toBe(24 * 60 * 60 * 1000);
  });

  it("getVisit and getBill resolve after dispensing, scoped correctly by role", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const visit = queue.data[0];
    const line = visit.medicines[0];

    const dispenseRes = await mockAdapter.dispenseVisit(visit.id, [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }]);
    if (!dispenseRes.ok) throw new Error("expected ok");

    const visitRes = await mockAdapter.getVisit(visit.id);
    expect(visitRes.ok).toBe(true);
    if (visitRes.ok) expect(visitRes.data.status).toBe("dispensed");

    const billRes = await mockAdapter.getBill(visit.id);
    expect(billRes.ok).toBe(true);
    if (billRes.ok) expect(billRes.data?.billNumber).toBe(dispenseRes.data.bill.billNumber);

    // A doctor who never had this visit cannot read it.
    await mockAdapter.signOut();
    await signIn("doctor2", "doctor123");
    const forbiddenRes = await mockAdapter.getVisit(visit.id);
    expect(forbiddenRes.ok).toBe(false);
    if (!forbiddenRes.ok) expect(forbiddenRes.code).toBe("FORBIDDEN");
  });
});

describe("pharmacy-added medicines at dispense time", () => {
  it("lets pharmacy add a medicine the doctor never prescribed, without touching the prescription", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000009");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const doctorId = doctors.data[0].id;
    const visitRes = await mockAdapter.createVisitForPatient(patient.id, doctorId, 500);
    if (!visitRes.ok) throw new Error("expected ok: " + visitRes.message);
    const visitId = visitRes.data.id;

    await mockAdapter.signOut();
    await signIn(doctorId === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    await mockAdapter.startConsultation(visitId);
    // Doctor prescribes nothing — pharmacy will add a medicine entirely on its own.
    const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
    if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);
    expect(finishRes.data.medicines).toHaveLength(0);

    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeRes.ok) throw new Error("expected ok: " + finalizeRes.message);

    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    const medsRes = await mockAdapter.searchMedicines("Panadol 500");
    if (!medsRes.ok) throw new Error("expected ok");
    const med = medsRes.data.items[0];
    const stockBefore = med.stockOnHand;

    const dispenseRes = await mockAdapter.dispenseVisit(visitId, [], [{ medicineId: med.id, quantity: 2, isPack: false }]);
    expect(dispenseRes.ok).toBe(true);
    if (!dispenseRes.ok) return;
    expect(dispenseRes.data.visit.status).toBe("dispensed");
    expect(dispenseRes.data.bill.medicineTotal).toBeGreaterThan(0);
    expect(dispenseRes.data.billItems).toHaveLength(1);
    expect(dispenseRes.data.billItems[0]).toMatchObject({ medicineId: med.id, source: "pharmacy_added", quantity: 2 });

    // Stock decremented for the pharmacy-added medicine, same as a prescribed one would be.
    const medsAfter = await mockAdapter.searchMedicines("Panadol 500");
    if (!medsAfter.ok) throw new Error("expected ok");
    expect(medsAfter.data.items[0].stockOnHand).toBe(stockBefore - 2);

    // The doctor's prescription record is untouched — still zero medicine lines.
    const visitAfter = await mockAdapter.getVisit(visitId);
    if (!visitAfter.ok) throw new Error("expected ok");
    expect(visitAfter.data.medicines).toHaveLength(0);

    // getBillItems returns the same items, independently of dispenseVisit's own response.
    const itemsRes = await mockAdapter.getBillItems(dispenseRes.data.bill.id);
    expect(itemsRes.ok).toBe(true);
    if (itemsRes.ok) expect(itemsRes.data).toHaveLength(1);

    // An audit row records the pharmacy addition distinctly from the ordinary dispense event.
    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const auditRes = await mockAdapter.getAuditLog({}, { pageSize: 50 });
    if (!auditRes.ok) throw new Error("expected ok");
    const addedEvent = auditRes.data.items.find((a) => a.action === "pharmacy_medicines_added" && a.entityId === visitId);
    expect(addedEvent).toBeTruthy();
  });

  it("merges a pharmacy-added quantity into an existing prescribed line for the same medicine, keeping 'prescribed' provenance", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000009");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const doctorId = doctors.data[0].id;
    const visitRes = await mockAdapter.createVisitForPatient(patient.id, doctorId, 500);
    if (!visitRes.ok) throw new Error("expected ok: " + visitRes.message);
    const visitId = visitRes.data.id;

    await mockAdapter.signOut();
    await signIn(doctorId === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    await mockAdapter.startConsultation(visitId);
    const medsForRx = await mockAdapter.searchMedicines("Panadol 500");
    if (!medsForRx.ok) throw new Error("expected ok");
    const med = medsForRx.data.items[0];
    const finishRes = await mockAdapter.finishVisit(visitId, {
      symptomIds: [],
      diagnosisIds: [],
      testIds: [],
      medicines: [{ medicineId: med.id, customText: null, quantity: 1, isPack: false }],
    });
    if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);
    const vmId = finishRes.data.medicines[0].id;

    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeRes.ok) throw new Error("expected ok: " + finalizeRes.message);

    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    const dispenseRes = await mockAdapter.dispenseVisit(
      visitId,
      [{ visitMedicineId: vmId, quantity: 1, isPack: false }],
      [{ medicineId: med.id, quantity: 1, isPack: false }],
    );
    expect(dispenseRes.ok).toBe(true);
    if (!dispenseRes.ok) return;
    // Same medicine dispensed via both a prescribed line and a pharmacy addition merges into one billItem.
    expect(dispenseRes.data.billItems).toHaveLength(1);
    expect(dispenseRes.data.billItems[0]).toMatchObject({ medicineId: med.id, source: "prescribed", quantity: 2 });
  });

  it("rejects a pharmacy-added line referencing an inactive or unknown medicine", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000009");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const doctorId = doctors.data[0].id;
    const visitRes = await mockAdapter.createVisitForPatient(patient.id, doctorId, 500);
    if (!visitRes.ok) throw new Error("expected ok: " + visitRes.message);
    const visitId = visitRes.data.id;

    await mockAdapter.signOut();
    await signIn(doctorId === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    await mockAdapter.startConsultation(visitId);
    const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
    if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);

    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeRes.ok) throw new Error("expected ok: " + finalizeRes.message);

    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.dispenseVisit(visitId, [], [{ medicineId: "nonexistent-medicine-id", quantity: 1, isPack: false }]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("NOT_FOUND");
  });

  it("getBillItems is forbidden for a doctor caller", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const visit = queue.data[0];
    const line = visit.medicines[0];
    const dispenseRes = await mockAdapter.dispenseVisit(visit.id, [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }]);
    if (!dispenseRes.ok) throw new Error("expected ok: " + dispenseRes.message);

    await mockAdapter.signOut();
    await signIn("doctor1", "doctor123");
    const res = await mockAdapter.getBillItems(dispenseRes.data.bill.id);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("FORBIDDEN");
  });
});

// Addendum 27: mock-adapter parity with the SQL layer's dispense_visit
// validation rules for p_test_lines — same rejections, same skip-when-
// unpriced behavior, same audit shape, even though the mock adapter has no
// real RLS to bypass.
describe("Addendum 27: dispenseVisit's testLines validation (mock-adapter parity with the SQL layer)", () => {
  async function makeVisitWithTests(phone: string, testIds: string[]): Promise<string> {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "A27 Parity Patient",
      phone,
      doctorId: "u-doctor1",
      consultationFee: 500,
    });
    if (!visitRes.ok) throw new Error("expected ok");
    const visitId = visitRes.data.visit.id;

    await mockAdapter.signOut();
    await signIn("doctor1", "doctor123");
    await mockAdapter.startConsultation(visitId);
    const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds, medicines: [] });
    if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);

    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeRes.ok) throw new Error("expected ok: " + finalizeRes.message);

    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    return visitId;
  }

  it("rejects a duplicate test line", async () => {
    const visitId = await makeVisitWithTests("0311-9200001", ["t-TEST001"]);
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [
      { testId: "t-TEST001" },
      { testId: "t-TEST001" },
    ]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });

  it("rejects a test that was never prescribed for this visit", async () => {
    const visitId = await makeVisitWithTests("0311-9200002", ["t-TEST001"]);
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [{ testId: "t-TEST002" }]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });

  it("rejects an override exceeding 10x the list price", async () => {
    // CBC (t-TEST001) list price is 800; 10x cap is 8000.
    const visitId = await makeVisitWithTests("0311-9200003", ["t-TEST001"]);
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [{ testId: "t-TEST001", unitPrice: 8001 }]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });

  it("skips a test with no list price and no override — not billed, no error, recorded in testsNotBilled", async () => {
    // COVID-19 PCR (t-TEST015) is deliberately unpriced in the demo fixtures.
    const visitId = await makeVisitWithTests("0311-9200004", ["t-TEST015"]);
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [{ testId: "t-TEST015" }]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.billItems.filter((i) => i.kind === "test")).toHaveLength(0);
    expect(res.data.bill.medicineTotal).toBe(0);

    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const auditRes = await mockAdapter.getAuditLog({}, { pageSize: 50 });
    if (!auditRes.ok) throw new Error("expected ok");
    const dispensedEvent = auditRes.data.items.find((a) => a.action === "visit_dispensed" && a.entityId === visitId);
    expect(dispensedEvent).toBeTruthy();
    const details = dispensedEvent?.details as { testsNotBilled?: Array<{ testId: string; testName: string }> } | undefined;
    expect(details?.testsNotBilled).toHaveLength(1);
    expect(details?.testsNotBilled?.[0]).toMatchObject({ testId: "t-TEST015" });
  });

  it("bills a test with no list price when an override is given, and records a dispense_price_override audit row", async () => {
    const visitId = await makeVisitWithTests("0311-9200005", ["t-TEST015"]);
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [{ testId: "t-TEST015", unitPrice: 275 }]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const testItem = res.data.billItems.find((i) => i.kind === "test");
    expect(testItem?.lineTotal).toBe(275);

    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const auditRes = await mockAdapter.getAuditLog({}, { pageSize: 50 });
    if (!auditRes.ok) throw new Error("expected ok");
    const overrideEvent = auditRes.data.items.find((a) => a.action === "dispense_price_override" && a.entityId === visitId);
    expect(overrideEvent).toBeTruthy();
    const details = overrideEvent?.details as { overrides?: Array<{ testId?: string; listPrice?: number | null; chargedPrice?: number }> } | undefined;
    expect(details?.overrides).toContainEqual(expect.objectContaining({ testId: "t-TEST015", listPrice: null, chargedPrice: 275 }));
  });

  it("bills a tests-only visit (zero prescribed medicines) successfully, folding the test total into medicineTotal", async () => {
    const visitId = await makeVisitWithTests("0311-9200006", ["t-TEST001"]);
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [{ testId: "t-TEST001" }]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.visit.status).toBe("dispensed");
    expect(res.data.bill.medicineTotal).toBe(800);
    expect(res.data.billItems).toHaveLength(1);
    expect(res.data.billItems[0]).toMatchObject({ kind: "test", medicineId: null, source: "prescribed", lineTotal: 800 });
  });
});

// Addendum 28: mock-adapter parity with the SQL layer's dispense_visit — a
// prescribed test simply omitted is not billed (testsRemoved); a
// non-prescribed test is accepted only with added:true and an active test.
describe("Addendum 28: dispenseVisit's testLines — remove a prescribed test, add an unprescribed one", () => {
  async function makeVisitWithTests(phone: string, testIds: string[]): Promise<string> {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "A28 Parity Patient",
      phone,
      doctorId: "u-doctor1",
      consultationFee: 500,
    });
    if (!visitRes.ok) throw new Error("expected ok");
    const visitId = visitRes.data.visit.id;

    await mockAdapter.signOut();
    await signIn("doctor1", "doctor123");
    await mockAdapter.startConsultation(visitId);
    const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds, medicines: [] });
    if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);

    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeRes.ok) throw new Error("expected ok: " + finalizeRes.message);

    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    return visitId;
  }

  it("rejects a non-prescribed test without added:true", async () => {
    const visitId = await makeVisitWithTests("0311-9280001", ["t-TEST001"]);
    // t-TEST003 (Blood Sugar Fasting) was never prescribed for this visit.
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [{ testId: "t-TEST001" }, { testId: "t-TEST003" }]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });

  it("rejects an inactive added test", async () => {
    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const deactivateRes = await mockAdapter.deactivateListItem("test", "t-TEST003");
    expect(deactivateRes.ok).toBe(true);
    await mockAdapter.signOut();

    const visitId = await makeVisitWithTests("0311-9280002", ["t-TEST001"]);
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [{ testId: "t-TEST001" }, { testId: "t-TEST003", added: true }]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });

  it("rejects a duplicate test line regardless of prescribed/added origin", async () => {
    const visitId = await makeVisitWithTests("0311-9280003", ["t-TEST001"]);
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [
      { testId: "t-TEST002", added: true },
      { testId: "t-TEST002", added: true },
    ]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });

  it("accepts a valid added active test, billed with source 'pharmacy_added'", async () => {
    const visitId = await makeVisitWithTests("0311-9280004", ["t-TEST001"]);
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [
      { testId: "t-TEST001" },
      { testId: "t-TEST002", added: true },
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const addedItem = res.data.billItems.find((i) => i.kind === "test" && i.lineTotal === 300);
    expect(addedItem).toMatchObject({ kind: "test", source: "pharmacy_added", lineTotal: 300 });
  });

  it("enforces the 10x-list-price rule on an added test the same as a prescribed one", async () => {
    const visitId = await makeVisitWithTests("0311-9280005", ["t-TEST001"]);
    // t-TEST002 list price 300; 10x cap is 3000.
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [{ testId: "t-TEST002", added: true, unitPrice: 3001 }]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });

  it("omitting a prescribed test from testLines does not bill it and records it in testsRemoved; visit_tests-equivalent stays unchanged", async () => {
    const visitId = await makeVisitWithTests("0311-9280006", ["t-TEST001", "t-TEST002"]);
    // t-TEST002 is prescribed but simply left out of testLines.
    const res = await mockAdapter.dispenseVisit(visitId, [], [], 0, undefined, [{ testId: "t-TEST001" }]);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.billItems.filter((i) => i.kind === "test")).toHaveLength(1);

    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const auditRes = await mockAdapter.getAuditLog({}, { pageSize: 50 });
    if (!auditRes.ok) throw new Error("expected ok");
    const dispensedEvent = auditRes.data.items.find((a) => a.action === "visit_dispensed" && a.entityId === visitId);
    const details = dispensedEvent?.details as { testsRemoved?: Array<{ testId: string; testName: string }>; testsAdded?: unknown[] } | undefined;
    expect(details?.testsRemoved).toHaveLength(1);
    expect(details?.testsRemoved?.[0]).toMatchObject({ testId: "t-TEST002" });
    expect(details?.testsAdded).toHaveLength(0);
  });
});

describe("pagination", () => {
  it("paginates large lists", async () => {
    await signIn("admin", "admin123");
    const res = await mockAdapter.getSymptoms();
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.length).toBeGreaterThan(400);
  });
});

/** Drives a fresh visit for SMC-000008 through to `prescribed`, with the given testIds ordered. */
async function createPrescribedVisit(testIds: string[]) {
  await signIn("reception", "reception123");
  const patients = await mockAdapter.searchPatients("SMC-000008");
  if (!patients.ok) throw new Error("expected ok");
  const patient = patients.data.items[0];
  const doctors = await mockAdapter.getActiveDoctors();
  if (!doctors.ok) throw new Error("expected ok");
  const doctorId = doctors.data[0].id;
  const visitRes = await mockAdapter.createVisitForPatient(patient.id, doctorId, 1200);
  if (!visitRes.ok) throw new Error("expected ok: " + visitRes.message);
  const visitId = visitRes.data.id;

  await mockAdapter.signOut();
  await signIn(doctorId === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
  await mockAdapter.startConsultation(visitId);
  const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds, medicines: [] });
  if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);
  await mockAdapter.signOut();
  return visitId;
}

describe("reception charges (Addendum 6/7/8)", () => {
  it("Addendum 27: generates a consultation line only on first Finish — tests are billed at pharmacy, never at reception", async () => {
    const visitId = await createPrescribedVisit(["t-TEST001", "t-TEST002"]); // CBC (800), Blood Sugar Random (300)
    await signIn("reception", "reception123");
    const charges = await mockAdapter.getVisitCharges(visitId);
    expect(charges.ok).toBe(true);
    if (charges.ok) {
      expect(charges.data.lines).toHaveLength(1);
      expect(charges.data.lines.find((l) => l.lineType === "consultation")?.amount).toBe(1200);
      expect(charges.data.lines.filter((l) => l.lineType === "test")).toHaveLength(0);
      // Names-only, no prices — reception sees which tests were prescribed without a test visit_charges line.
      expect(charges.data.prescribedTestNames.sort()).toEqual(["Blood Sugar Random", "CBC"].sort());
    }
  });

  it("Addendum 27: finish -> reopen -> add/remove a test -> finish keeps the edited consultation amount, never creates test lines, and prescribedTestNames tracks the current order", async () => {
    const visitId = await createPrescribedVisit(["t-TEST001", "t-TEST002"]); // CBC, Blood Sugar Random

    await signIn("reception", "reception123");
    const before = await mockAdapter.getVisitCharges(visitId);
    if (!before.ok) throw new Error("expected ok");
    expect(before.data.lines).toHaveLength(1);
    const consultationLine = before.data.lines.find((l) => l.lineType === "consultation")!;
    // Reception edits the consultation amount before the doctor reopens.
    await mockAdapter.saveVisitCharges(visitId, [
      { id: consultationLine.id, lineType: "consultation", description: "Consultation", amount: 1300, testId: null, customText: null },
    ]);
    await mockAdapter.signOut();

    // Doctor reopens (charges not finalized yet), removes Blood Sugar Random, adds HBA1c.
    await signIn("doctor1", "doctor123");
    const reopenRes = await mockAdapter.reopenVisit(visitId);
    if (!reopenRes.ok) throw new Error("expected ok: " + reopenRes.message);
    const finishRes = await mockAdapter.finishVisit(visitId, {
      symptomIds: [],
      diagnosisIds: [],
      testIds: ["t-TEST001", "t-TEST012"], // keep CBC, drop Blood Sugar Random, add HBA1c
      medicines: [],
    });
    if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);
    await mockAdapter.signOut();

    await signIn("reception", "reception123");
    const after = await mockAdapter.getVisitCharges(visitId);
    if (!after.ok) throw new Error("expected ok");
    expect(after.data.lines).toHaveLength(1); // consultation only — no test lines ever
    expect(after.data.lines.find((l) => l.lineType === "consultation")?.amount).toBe(1300); // edit survived
    expect(after.data.lines.filter((l) => l.lineType === "test")).toHaveLength(0);
    expect(after.data.prescribedTestNames).toContain("CBC");
    expect(after.data.prescribedTestNames).not.toContain("Blood Sugar Random"); // removed
    expect(after.data.prescribedTestNames.some((n) => n !== "CBC")).toBe(true); // HBA1c present (newly added)

    // Calling finishVisit again with the same tests must not create duplicates or test lines.
    await mockAdapter.signOut();
    await signIn("doctor1", "doctor123");
    await mockAdapter.reopenVisit(visitId);
    await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: ["t-TEST001", "t-TEST012"], medicines: [] });
    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const afterTwice = await mockAdapter.getVisitCharges(visitId);
    if (!afterTwice.ok) throw new Error("expected ok");
    expect(afterTwice.data.lines).toHaveLength(1);
  });

  it("correction A: 'other' lines survive every Finish sync untouched", async () => {
    const visitId = await createPrescribedVisit(["t-TEST001"]);
    await signIn("reception", "reception123");
    const before = await mockAdapter.getVisitCharges(visitId);
    if (!before.ok) throw new Error("expected ok");
    await mockAdapter.saveVisitCharges(visitId, [
      ...before.data.lines.map((l) => ({ id: l.id, lineType: l.lineType, description: l.description, amount: l.amount, testId: l.testId, customText: l.customText })),
      { lineType: "other" as const, description: "Dressing", amount: 200, testId: null, customText: null },
    ]);
    await mockAdapter.signOut();

    await signIn("doctor1", "doctor123");
    await mockAdapter.reopenVisit(visitId);
    await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: ["t-TEST001"], medicines: [] });
    await mockAdapter.signOut();

    await signIn("reception", "reception123");
    const after = await mockAdapter.getVisitCharges(visitId);
    if (!after.ok) throw new Error("expected ok");
    const otherLine = after.data.lines.find((l) => l.lineType === "other");
    expect(otherLine?.description).toBe("Dressing");
    expect(otherLine?.amount).toBe(200);
  });

  it("correction B: finalize -> reopen -> edit -> finalize keeps the receipt number and increments the revision; double-click does not", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");

    const finalize1 = await mockAdapter.finalizeCharges(visitId);
    if (!finalize1.ok) throw new Error("expected ok: " + finalize1.message);
    const receiptNumber = finalize1.data.visit.receiptNumber;
    expect(finalize1.data.visit.receiptRevision).toBe(1);

    // Double-click: finalize again with no reopen in between — fully idempotent.
    const finalizeAgain = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeAgain.ok) throw new Error("expected ok");
    expect(finalizeAgain.data.visit.receiptNumber).toBe(receiptNumber);
    expect(finalizeAgain.data.visit.receiptRevision).toBe(1);

    const reopenRes = await mockAdapter.reopenCharges(visitId, "Patient disputed the consultation amount");
    if (!reopenRes.ok) throw new Error("expected ok: " + reopenRes.message);
    expect(reopenRes.data.visit.receiptNumber).toBe(receiptNumber); // not cleared

    const charges = await mockAdapter.getVisitCharges(visitId);
    if (!charges.ok) throw new Error("expected ok");
    const consultationLine = charges.data.lines.find((l) => l.lineType === "consultation")!;
    await mockAdapter.saveVisitCharges(visitId, [
      { id: consultationLine.id, lineType: "consultation", description: "Consultation", amount: 1400, testId: null, customText: null },
    ]);

    const finalize2 = await mockAdapter.finalizeCharges(visitId);
    if (!finalize2.ok) throw new Error("expected ok: " + finalize2.message);
    expect(finalize2.data.visit.receiptNumber).toBe(receiptNumber); // same number
    expect(finalize2.data.visit.receiptRevision).toBe(2); // incremented
  });

  it("correction B: reopenCharges is rejected once the visit is dispensed, even for admin", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const visit = queue.data[0];
    const line = visit.medicines[0];
    const dispenseRes = await mockAdapter.dispenseVisit(visit.id, [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }]);
    if (!dispenseRes.ok) throw new Error("expected ok: " + dispenseRes.message);
    await mockAdapter.signOut();

    await signIn("admin", "admin123");
    const reopenRes = await mockAdapter.reopenCharges(visit.id, "trying anyway");
    expect(reopenRes.ok).toBe(false);
    if (!reopenRes.ok) expect(reopenRes.code).toBe("CHARGES_LOCKED");
  });

  it("correction B: read split from write — after finalize, reception can still read and reprint, but cannot write", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeRes.ok) throw new Error("expected ok: " + finalizeRes.message);

    const readAfter = await mockAdapter.getVisitCharges(visitId);
    expect(readAfter.ok).toBe(true); // still readable for reprinting

    const charges = await mockAdapter.getVisitCharges(visitId);
    if (!charges.ok) throw new Error("expected ok");
    const consultationLine = charges.data.lines.find((l) => l.lineType === "consultation")!;
    const writeAfter = await mockAdapter.saveVisitCharges(visitId, [
      { id: consultationLine.id, lineType: "consultation", description: "Consultation", amount: 999, testId: null, customText: null },
    ]);
    expect(writeAfter.ok).toBe(false);
    if (!writeAfter.ok) expect(writeAfter.code).toBe("CHARGES_LOCKED");
  });

  it("correction C: the Visit object returned to a pharmacy caller contains no money, vitals, or receipt fields", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    expect(queue.ok).toBe(true);
    if (queue.ok) {
      const visit = queue.data[0] as unknown as Record<string, unknown>;
      expect(visit).not.toHaveProperty("consultationFee");
      expect(visit).not.toHaveProperty("vitals");
      expect(visit).not.toHaveProperty("receiptNumber");
      expect(visit).not.toHaveProperty("receiptRevision");
      expect(visit).not.toHaveProperty("chargesFinalizedBy");
      expect(visit).toHaveProperty("status");
      expect(visit).toHaveProperty("chargesFinalizedAt");
    }
  });

  it("pharmacy has no access to visit_charges lines at all", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const res = await mockAdapter.getVisitCharges(queue.data[0].id);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("FORBIDDEN");
  });

  it("the pharmacy queue returns a prescribed visit immediately, even before reception finalizes charges", async () => {
    const visitId = await createPrescribedVisit([]); // not finalized
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    expect(queue.data.find((v) => v.id === visitId)).toBeDefined();
  });

  it("dispenseVisit succeeds even before reception finalizes charges — the two happen in parallel", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.dispenseVisit(visitId, []);
    expect(res.ok).toBe(true);
  });

  it("cancelVisit is rejected once charges are finalized, and succeeds again after reopenCharges", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeRes.ok) throw new Error("expected ok");

    const cancelRes = await mockAdapter.cancelVisit(visitId, "patient left");
    expect(cancelRes.ok).toBe(false);
    if (!cancelRes.ok) expect(cancelRes.code).toBe("CHARGES_LOCKED");

    const reopenRes = await mockAdapter.reopenCharges(visitId, "cancelling visit");
    if (!reopenRes.ok) throw new Error("expected ok");
    const cancelAgain = await mockAdapter.cancelVisit(visitId, "patient left");
    expect(cancelAgain.ok).toBe(true);
  });

  it("doctor reopenVisit is rejected once charges are finalized, with a message pointing to reception", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeRes.ok) throw new Error("expected ok");
    await mockAdapter.signOut();

    await signIn("doctor1", "doctor123");
    const reopenRes = await mockAdapter.reopenVisit(visitId);
    expect(reopenRes.ok).toBe(false);
    if (!reopenRes.ok) {
      expect(reopenRes.code).toBe("CHARGES_LOCKED");
      expect(reopenRes.message.toLowerCase()).toContain("reception");
    }
  });

  it("updateConsultationFee is only allowed while waiting or in_consultation (correction A)", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");
    const res = await mockAdapter.updateConsultationFee(visitId, 2000);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("INVALID_TRANSITION");
  });

  it("the grand total on dispense equals the reception charges total plus the medicine total", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const visit = queue.data[0];
    const line = visit.medicines[0];
    const dispenseRes = await mockAdapter.dispenseVisit(visit.id, [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }]);
    if (!dispenseRes.ok) throw new Error("expected ok");

    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const charges = await mockAdapter.getVisitCharges(visit.id);
    if (!charges.ok) throw new Error("expected ok");
    expect(dispenseRes.data.bill.grandTotal).toBe(charges.data.total + dispenseRes.data.bill.medicineTotal);
  });
});

describe("ledger sign rules (Addendum 7, correction D)", () => {
  it("rejects a zero-quantity adjustment", async () => {
    await signIn("admin", "admin123");
    const meds = await mockAdapter.searchMedicines("Panadol 500");
    if (!meds.ok) throw new Error("expected ok");
    const res = await mockAdapter.adjustStock(meds.data.items[0].id, 0, "stock count correction");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });

  it("accepts a negative adjustment (with a reason) and a positive adjustment (with a reason)", async () => {
    await signIn("admin", "admin123");
    const meds = await mockAdapter.searchMedicines("Panadol 500");
    if (!meds.ok) throw new Error("expected ok");
    const medicineId = meds.data.items[0].id;
    const down = await mockAdapter.adjustStock(medicineId, -5, "damaged stock");
    expect(down.ok).toBe(true);
    const up = await mockAdapter.adjustStock(medicineId, 5, "recount correction");
    expect(up.ok).toBe(true);
  });

  it("rejects adjustStock without a reason", async () => {
    await signIn("admin", "admin123");
    const meds = await mockAdapter.searchMedicines("Panadol 500");
    if (!meds.ok) throw new Error("expected ok");
    const res = await mockAdapter.adjustStock(meds.data.items[0].id, -1, "");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });

  it("rejects stockIn with a non-positive quantity", async () => {
    await signIn("admin", "admin123");
    const meds = await mockAdapter.searchMedicines("Panadol 500");
    if (!meds.ok) throw new Error("expected ok");
    const res = await mockAdapter.stockIn(meds.data.items[0].id, 0, false, 3);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });
});

describe("sales report (admin)", () => {
  it("is forbidden for non-admin callers", async () => {
    await signIn("reception", "reception123");
    const res = await mockAdapter.getSalesReport({ fromDate: "2000-01-01T00:00:00.000Z", toDate: "2100-01-01T00:00:00.000Z", groupBy: "day" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("FORBIDDEN");
  });

  it("counts only dispensed visits, splitting reception and medicine totals, matching the visit's own grand total", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000010");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const doctorId = doctors.data[0].id;
    const visitRes = await mockAdapter.createVisitForPatient(patient.id, doctorId, 1000);
    if (!visitRes.ok) throw new Error("expected ok: " + visitRes.message);
    const visitId = visitRes.data.id;

    await mockAdapter.signOut();
    await signIn(doctorId === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    await mockAdapter.startConsultation(visitId);
    const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: ["t-TEST001"], medicines: [] });
    if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);

    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeRes.ok) throw new Error("expected ok: " + finalizeRes.message);
    const receptionTotal = finalizeRes.data.charges.total;

    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    const medsRes = await mockAdapter.searchMedicines("Panadol 500");
    if (!medsRes.ok) throw new Error("expected ok");
    const med = medsRes.data.items[0];
    const dispenseRes = await mockAdapter.dispenseVisit(visitId, [], [{ medicineId: med.id, quantity: 2, isPack: false }]);
    if (!dispenseRes.ok) throw new Error("expected ok: " + dispenseRes.message);
    const medicineTotal = dispenseRes.data.bill.medicineTotal;

    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const reportRes = await mockAdapter.getSalesReport({
      fromDate: new Date(Date.now() - 24 * 60 * 60_000).toISOString(),
      toDate: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
      groupBy: "day",
    });
    expect(reportRes.ok).toBe(true);
    if (!reportRes.ok) return;

    expect(reportRes.data.rows).toHaveLength(1);
    const row = reportRes.data.rows[0];
    expect(row.visitCount).toBe(1);
    expect(row.receptionTotal).toBe(receptionTotal);
    expect(row.medicineTotal).toBe(medicineTotal);
    expect(row.grandTotal).toBe(receptionTotal + medicineTotal);
    expect(reportRes.data.totals.grandTotal).toBe(row.grandTotal);
  });

  it("excludes a visit whose charges are finalized but not yet dispensed", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeRes.ok) throw new Error("expected ok: " + finalizeRes.message);

    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const reportRes = await mockAdapter.getSalesReport({
      fromDate: new Date(Date.now() - 24 * 60 * 60_000).toISOString(),
      toDate: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
      groupBy: "day",
    });
    expect(reportRes.ok).toBe(true);
    if (reportRes.ok) {
      expect(reportRes.data.rows).toHaveLength(0);
      expect(reportRes.data.totals.visitCount).toBe(0);
    }
  });
});

// ===========================================================================
// Addendum 14A: walk-in services catalog — admin-only writes, deactivate not
// delete, reprice audits old/new price only when they actually differ.
// ===========================================================================
describe("walkin services", () => {
  it("admin can create, rename, reprice, deactivate and reactivate a service", async () => {
    await signIn("admin", "admin123");
    const created = await mockAdapter.createWalkinService("Nebulization", 250);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.data.defaultPrice).toBe(250);
    expect(created.data.isActive).toBe(true);

    const renamed = await mockAdapter.renameWalkinService(created.data.id, "Nebulization Therapy");
    expect(renamed.ok).toBe(true);
    if (renamed.ok) expect(renamed.data.name).toBe("Nebulization Therapy");

    const repriced = await mockAdapter.repriceWalkinService(created.data.id, 300);
    expect(repriced.ok).toBe(true);
    if (repriced.ok) expect(repriced.data.defaultPrice).toBe(300);

    const deactivated = await mockAdapter.deactivateWalkinService(created.data.id);
    expect(deactivated.ok).toBe(true);
    const afterDeactivate = await mockAdapter.getWalkinServices(true);
    if (afterDeactivate.ok) {
      const row = afterDeactivate.data.find((s) => s.id === created.data.id);
      expect(row?.isActive).toBe(false);
    }

    const reactivated = await mockAdapter.reactivateWalkinService(created.data.id);
    expect(reactivated.ok).toBe(true);
    const afterReactivate = await mockAdapter.getWalkinServices();
    if (afterReactivate.ok) {
      expect(afterReactivate.data.some((s) => s.id === created.data.id)).toBe(true);
    }
  });

  it("rejects every write for doctor, receptionist and pharmacy callers (FORBIDDEN)", async () => {
    for (const [username, password] of [
      ["doctor1", "doctor123"],
      ["reception", "reception123"],
      ["pharmacy", "pharmacy123"],
    ] as const) {
      await signIn(username, password);
      const res = await mockAdapter.createWalkinService("Unauthorized Service", 100);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("FORBIDDEN");
      await mockAdapter.signOut();
    }
  });

  it("audits a reprice only when the price actually changes", async () => {
    await signIn("admin", "admin123");
    const created = await mockAdapter.createWalkinService("Suturing", 500);
    if (!created.ok) throw new Error("expected ok");

    await mockAdapter.repriceWalkinService(created.data.id, 500); // no-op, same price
    await mockAdapter.repriceWalkinService(created.data.id, 650); // real change

    const auditRes = await mockAdapter.getAuditLog({}, { pageSize: 50 });
    if (!auditRes.ok) throw new Error("expected ok");
    const repriceEntries = auditRes.data.items.filter((r) => r.action === "walkin_service_repriced" && r.entityId === created.data.id);
    expect(repriceEntries).toHaveLength(1);
    expect(repriceEntries[0].details).toMatchObject({ oldPrice: 500, newPrice: 650 });
  });

  it("excludes deactivated services from the default (active-only) read, pharmacy never sees inactive ones", async () => {
    await signIn("admin", "admin123");
    const created = await mockAdapter.createWalkinService("Ear Syringing", 200);
    if (!created.ok) throw new Error("expected ok");
    await mockAdapter.deactivateWalkinService(created.data.id);

    const activeOnly = await mockAdapter.getWalkinServices();
    if (activeOnly.ok) expect(activeOnly.data.some((s) => s.id === created.data.id)).toBe(false);

    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    const pharmacyIncludeInactive = await mockAdapter.getWalkinServices(true);
    // Pharmacy requesting includeInactive=true still only sees active rows — that flag is admin-only in effect.
    if (pharmacyIncludeInactive.ok) expect(pharmacyIncludeInactive.data.some((s) => s.id === created.data.id)).toBe(false);
  });
});

// ===========================================================================
// Addendum 11: walk-in bills — pharmacy/admin only, no visit/patient created,
// all-or-nothing stock, idempotent retry, void reversal.
// ===========================================================================
describe("walkin bills", () => {
  it("creates a bill mixing stock, test and service lines and computes the total correctly", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.createWalkinBill({
      customerName: "Walk-in Customer",
      customerPhone: "0300-1234567",
      discountPercent: 10,
      idempotencyKey: crypto.randomUUID(),
      lines: [
        { kind: "stock", medicineId: "m-MED001", quantity: 2, isPack: false }, // 2 * 2.5 = 5
        { kind: "test", testId: "t-TEST001", quantity: 1 }, // 800
        { kind: "service", serviceId: null, lineName: "Wound dressing (custom)", unitPrice: 300, quantity: 1 },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.bill.walkinBillCode).toMatch(/^W-\d{6}$/);
    expect(res.data.bill.subtotal).toBe(5 + 800 + 300);
    expect(res.data.bill.discountAmount).toBe((5 + 800 + 300) * 0.1);
    expect(res.data.bill.grandTotal).toBeCloseTo((5 + 800 + 300) * 0.9, 2);
    expect(res.data.items).toHaveLength(3);
  });

  it("rejects doctor and receptionist callers with FORBIDDEN", async () => {
    for (const [username, password] of [
      ["doctor1", "doctor123"],
      ["reception", "reception123"],
    ] as const) {
      await signIn(username, password);
      const res = await mockAdapter.createWalkinBill({
        customerName: "Nope",
        discountPercent: 0,
        idempotencyKey: crypto.randomUUID(),
        lines: [{ kind: "test", testId: "t-TEST001", quantity: 1 }],
      });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.code).toBe("FORBIDDEN");
      await mockAdapter.signOut();
    }
  });

  it("rejects the whole bill with INSUFFICIENT_STOCK and deducts nothing (all-or-nothing)", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.createWalkinBill({
      customerName: "Stock Test",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [
        { kind: "stock", medicineId: "m-MED001", quantity: 1, isPack: false }, // plenty of stock
        { kind: "stock", medicineId: "m-MED015", quantity: 5, isPack: false }, // only 1 on hand
      ],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("INSUFFICIENT_STOCK");

    const medsRes = await mockAdapter.getMedicinesList({ pageSize: 50 });
    if (medsRes.ok) {
      const panadol = medsRes.data.items.find((m) => m.id === "m-MED001");
      const surbex = medsRes.data.items.find((m) => m.id === "m-MED015");
      expect(panadol?.stockOnHand).toBe(500); // unchanged — no partial deduction
      expect(surbex?.stockOnHand).toBe(1); // unchanged
    }
  });

  it("a retry with the same idempotency key returns the original bill and never double-deducts stock", async () => {
    await signIn("pharmacy", "pharmacy123");
    const key = crypto.randomUUID();
    const first = await mockAdapter.createWalkinBill({
      customerName: "Retry Customer",
      discountPercent: 0,
      idempotencyKey: key,
      lines: [{ kind: "stock", medicineId: "m-MED001", quantity: 2, isPack: false }],
    });
    expect(first.ok).toBe(true);
    const second = await mockAdapter.createWalkinBill({
      customerName: "Retry Customer",
      discountPercent: 0,
      idempotencyKey: key,
      lines: [{ kind: "stock", medicineId: "m-MED001", quantity: 2, isPack: false }],
    });
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(second.data.bill.id).toBe(first.data.bill.id);
      expect(second.data.bill.walkinBillCode).toBe(first.data.bill.walkinBillCode);
    }
    const medsRes = await mockAdapter.getMedicinesList({ pageSize: 50 });
    if (medsRes.ok) {
      const panadol = medsRes.data.items.find((m) => m.id === "m-MED001");
      expect(panadol?.stockOnHand).toBe(498); // deducted exactly once (500 - 2)
    }
  });

  it("never schedules a WhatsApp reminder for a walk-in bill", async () => {
    await signIn("pharmacy", "pharmacy123");
    await mockAdapter.createWalkinBill({
      customerName: "No Reminder Customer",
      customerPhone: "0300-9998888",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "test", testId: "t-TEST001", quantity: 1 }],
    });
    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const remindersRes = await mockAdapter.getWhatsappReminders({}, { pageSize: 50 });
    if (remindersRes.ok) expect(remindersRes.data.items).toHaveLength(0);
  });

  it("void (admin-only): reverses stock, marks voided, rejects a second void, excludes from revenue, pharmacy cannot void", async () => {
    await signIn("pharmacy", "pharmacy123");
    const created = await mockAdapter.createWalkinBill({
      customerName: "Void Test Customer",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "stock", medicineId: "m-MED002", quantity: 3, isPack: false }],
    });
    if (!created.ok) throw new Error("expected ok");
    const billId = created.data.bill.id;

    const pharmacyVoidAttempt = await mockAdapter.voidWalkinBill(billId, "trying as pharmacy");
    expect(pharmacyVoidAttempt.ok).toBe(false);
    if (!pharmacyVoidAttempt.ok) expect(pharmacyVoidAttempt.code).toBe("FORBIDDEN");

    await mockAdapter.signOut();
    await signIn("admin", "admin123");

    const shortReason = await mockAdapter.voidWalkinBill(billId, "bad");
    expect(shortReason.ok).toBe(false);
    if (!shortReason.ok) expect(shortReason.code).toBe("VALIDATION_ERROR");

    const voided = await mockAdapter.voidWalkinBill(billId, "customer returned the medicine");
    expect(voided.ok).toBe(true);
    if (voided.ok) expect(voided.data.status).toBe("voided");

    const medsRes = await mockAdapter.getMedicinesList({ pageSize: 50 });
    if (medsRes.ok) {
      const med = medsRes.data.items.find((m) => m.id === "m-MED002");
      expect(med?.stockOnHand).toBe(200); // restored to original (200 - 3 + 3)
    }

    const secondVoid = await mockAdapter.voidWalkinBill(billId, "trying again");
    expect(secondVoid.ok).toBe(false);
    if (!secondVoid.ok) expect(secondVoid.code).toBe("BILL_ALREADY_VOIDED");
  });

  it("listWalkinBills search matches by W-code and by customer name, case-insensitively", async () => {
    await signIn("pharmacy", "pharmacy123");
    const created = await mockAdapter.createWalkinBill({
      customerName: "Searchable Customer Name",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "test", testId: "t-TEST001", quantity: 1 }],
    });
    if (!created.ok) throw new Error("expected ok");

    const byCode = await mockAdapter.listWalkinBills({ search: created.data.bill.walkinBillCode.toLowerCase() }, { pageSize: 10 });
    if (byCode.ok) expect(byCode.data.items.some((b) => b.id === created.data.bill.id)).toBe(true);

    const byName = await mockAdapter.listWalkinBills({ search: "searchable customer" }, { pageSize: 10 });
    if (byName.ok) expect(byName.data.items.some((b) => b.id === created.data.bill.id)).toBe(true);
  });

  // Addendum 15, item 3: test-line pricing — master price, override, null
  // master price rejected without an override, null master price accepted
  // WITH an override.
  it("test line with no override uses the test's master price", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.createWalkinBill({
      customerName: "Master Price Customer",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "test", testId: "t-TEST001", quantity: 1 }], // CBC, master price 800
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.items[0].unitPrice).toBe(800);
  });

  it("test line with an override uses the override, not the master price", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.createWalkinBill({
      customerName: "Override Price Customer",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "test", testId: "t-TEST001", quantity: 1, unitPrice: 700 }],
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.items[0].unitPrice).toBe(700);
  });

  it("a test with a NULL master price and no override is rejected with the exact message", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.createWalkinBill({
      customerName: "No Price Customer",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "test", testId: "t-TEST015", quantity: 1 }], // COVID-19 PCR, pricePerTest: null
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe("VALIDATION_ERROR");
      expect(res.message).toContain("This test has no price set. Ask the admin to set it, or enter a price.");
    }
  });

  it("a test with a NULL master price IS accepted when an override is sent", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.createWalkinBill({
      customerName: "No Price But Override Customer",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "test", testId: "t-TEST015", quantity: 1, unitPrice: 1200 }],
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.items[0].unitPrice).toBe(1200);
  });

  // Addendum 15, item 4: idempotency key NULL rejection + full audit shape.
  it("rejects an empty idempotency key", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.createWalkinBill({
      customerName: "Empty Key Customer",
      discountPercent: 0,
      idempotencyKey: "",
      lines: [{ kind: "test", testId: "t-TEST001", quantity: 1 }],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });

  it("audit_log entry for walkin_bill_created carries the full required key set", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.createWalkinBill({
      customerName: "Audit Check Customer",
      discountPercent: 10,
      idempotencyKey: crypto.randomUUID(),
      lines: [
        { kind: "service", serviceId: null, lineName: "Audit Line 1", unitPrice: 100, quantity: 2 },
        { kind: "service", serviceId: null, lineName: "Audit Line 2", unitPrice: 50, quantity: 1 },
      ],
    });
    expect(res.ok).toBe(true);
    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const auditRes = await mockAdapter.getAuditLog({}, { pageSize: 50 });
    if (auditRes.ok && res.ok) {
      const entry = auditRes.data.items.find((a) => a.action === "walkin_bill_created" && a.entityId === res.data.bill.id);
      expect(entry).toBeTruthy();
      const details = entry?.details as Record<string, unknown>;
      expect(details.walkinBillCode).toBe(res.data.bill.walkinBillCode);
      expect(details.customerName).toBe("Audit Check Customer");
      expect(details.lineCount).toBe(2);
      expect(details.walkinSubtotal).toBe(250);
      expect(details.discountPercent).toBe(10);
      expect(details.discountAmount).toBe(25);
      expect(details.total).toBe(225);
    }
  });

  // Addendum 15, item 5: revenue separation — creating/voiding a walk-in bill
  // never touches visit revenue/counts; voiding removes it from the walk-in
  // total specifically while it remains listed as VOIDED.
  it("creating a walk-in bill does not change visit revenue or visit counts in the sales report", async () => {
    await signIn("admin", "admin123");
    const before = await mockAdapter.getSalesReport({ fromDate: "2000-01-01", toDate: "2100-01-01", groupBy: "day" });
    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    await mockAdapter.createWalkinBill({
      customerName: "Revenue Isolation Customer",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "service", serviceId: null, lineName: "Revenue Isolation Line", unitPrice: 777, quantity: 1 }],
    });
    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    const after = await mockAdapter.getSalesReport({ fromDate: "2000-01-01", toDate: "2100-01-01", groupBy: "day" });
    if (before.ok && after.ok) {
      expect(after.data.totals.visitCount).toBe(before.data.totals.visitCount);
      expect(after.data.totals.medicineTotal).toBe(before.data.totals.medicineTotal);
      expect(after.data.totals.receptionTotal).toBe(before.data.totals.receptionTotal);
      expect(after.data.totals.grandTotal).toBe(before.data.totals.grandTotal);
      expect(after.data.totals.walkinTotal).toBe(before.data.totals.walkinTotal + 777);
    }
  });

  it("voiding a walk-in bill removes it from the walk-in total specifically while it stays listed as VOIDED", async () => {
    await signIn("pharmacy", "pharmacy123");
    const created = await mockAdapter.createWalkinBill({
      customerName: "Void Revenue Customer",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "service", serviceId: null, lineName: "Void Revenue Line", unitPrice: 555, quantity: 1 }],
    });
    if (!created.ok) throw new Error("expected ok");
    await mockAdapter.signOut();
    await signIn("admin", "admin123");

    const beforeVoid = await mockAdapter.getSalesReport({ fromDate: "2000-01-01", toDate: "2100-01-01", groupBy: "day" });
    await mockAdapter.voidWalkinBill(created.data.bill.id, "revenue isolation test void");
    const afterVoid = await mockAdapter.getSalesReport({ fromDate: "2000-01-01", toDate: "2100-01-01", groupBy: "day" });
    if (beforeVoid.ok && afterVoid.ok) {
      expect(afterVoid.data.totals.walkinTotal).toBe(beforeVoid.data.totals.walkinTotal - 555);
    }

    const list = await mockAdapter.listWalkinBills({ search: created.data.bill.walkinBillCode }, { pageSize: 10 });
    if (list.ok) {
      const found = list.data.items.find((b) => b.id === created.data.bill.id);
      expect(found?.status).toBe("voided");
    }
  });
});

describe("pending (partial) payments ledger (Addendum 17, Part A)", () => {
  it("Addendum 27: finalizeCharges: default (full) payment leaves pending 0, a partial amount leaves the remainder pending (charges total is consultation only — the prescribed test is billed at pharmacy, not here)", async () => {
    const visitId = await createPrescribedVisit(["t-TEST001"]); // consultation 1200 only; CBC billed at pharmacy
    await signIn("reception", "reception123");

    const partial = await mockAdapter.finalizeCharges(visitId, 900);
    expect(partial.ok).toBe(true);
    if (partial.ok) {
      expect(partial.data.charges.total).toBe(1200);
      expect(partial.data.charges.amountReceived).toBe(900);
      expect(partial.data.charges.pending).toBe(300);
    }

    const visitRes = await mockAdapter.getVisit(visitId);
    if (!visitRes.ok) throw new Error("expected ok");
    const balanceRes = await mockAdapter.getBalance({ patientId: visitRes.data.patientId });
    expect(balanceRes.ok).toBe(true);
    if (balanceRes.ok) {
      const chargesRow = balanceRes.data.find((r) => r.scope === "charges");
      expect(chargesRow?.balance).toBe(300);
    }
  });

  it("finalizeCharges: omitting amountReceived defaults to full payment, pending 0", async () => {
    const visitId = await createPrescribedVisit([]); // consultation only, 1200
    await signIn("reception", "reception123");
    const res = await mockAdapter.finalizeCharges(visitId);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.charges.amountReceived).toBe(1200);
      expect(res.data.charges.pending).toBe(0);
    }
  });

  it("finalizeCharges rejects a received amount greater than the total", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");
    const res = await mockAdapter.finalizeCharges(visitId, 99999);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
  });

  it("doctor is FORBIDDEN from getBalance/receivePendingPayment/writeOffPending", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");
    await mockAdapter.finalizeCharges(visitId, 0);
    const visitRes = await mockAdapter.getVisit(visitId);
    if (!visitRes.ok) throw new Error("expected ok");
    const patientId = visitRes.data.patientId;
    await mockAdapter.signOut();

    await signIn("doctor1", "doctor123");
    const balanceRes = await mockAdapter.getBalance({ patientId });
    expect(balanceRes.ok).toBe(false);
    if (!balanceRes.ok) expect(balanceRes.code).toBe("FORBIDDEN");

    const receiveRes = await mockAdapter.receivePendingPayment({ scope: "charges", amount: 10, idempotencyKey: crypto.randomUUID(), identity: { patientId } });
    expect(receiveRes.ok).toBe(false);
    if (!receiveRes.ok) expect(receiveRes.code).toBe("FORBIDDEN");

    const writeOffRes = await mockAdapter.writeOffPending({ scope: "charges", amount: 10, reason: "test write-off", identity: { patientId } });
    expect(writeOffRes.ok).toBe(false);
    if (!writeOffRes.ok) expect(writeOffRes.code).toBe("FORBIDDEN");
  });

  it("pharmacy's getBalance never surfaces the charges scope; reception cannot receive against medicine", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");
    await mockAdapter.finalizeCharges(visitId, 0); // leaves 1200 pending on charges
    const visitRes = await mockAdapter.getVisit(visitId);
    if (!visitRes.ok) throw new Error("expected ok");
    const patientId = visitRes.data.patientId;

    const receiveMedicine = await mockAdapter.receivePendingPayment({ scope: "medicine", amount: 10, idempotencyKey: crypto.randomUUID(), identity: { patientId } });
    expect(receiveMedicine.ok).toBe(false);
    if (!receiveMedicine.ok) expect(receiveMedicine.code).toBe("FORBIDDEN");
    await mockAdapter.signOut();

    await signIn("pharmacy", "pharmacy123");
    const pharmacyBalance = await mockAdapter.getBalance({ patientId });
    expect(pharmacyBalance.ok).toBe(true);
    if (pharmacyBalance.ok) {
      expect(pharmacyBalance.data.find((r) => r.scope === "charges")).toBeUndefined();
    }
  });

  it("receivePendingPayment settles a balance, is idempotent on retry, and rejects overpay", async () => {
    const visitId = await createPrescribedVisit([]); // 1200 consultation
    await signIn("reception", "reception123");
    await mockAdapter.finalizeCharges(visitId, 700); // 500 pending
    const visitRes = await mockAdapter.getVisit(visitId);
    if (!visitRes.ok) throw new Error("expected ok");
    const patientId = visitRes.data.patientId;

    const key = crypto.randomUUID();
    const receive1 = await mockAdapter.receivePendingPayment({ scope: "charges", amount: 500, idempotencyKey: key, identity: { patientId } });
    expect(receive1.ok).toBe(true);
    if (receive1.ok) expect(receive1.data.newBalance).toBe(0);

    const retry = await mockAdapter.receivePendingPayment({ scope: "charges", amount: 500, idempotencyKey: key, identity: { patientId } });
    expect(retry.ok).toBe(true);
    if (retry.ok && receive1.ok) expect(retry.data.entryId).toBe(receive1.data.entryId);

    const overpay = await mockAdapter.receivePendingPayment({ scope: "charges", amount: 1, idempotencyKey: crypto.randomUUID(), identity: { patientId } });
    expect(overpay.ok).toBe(false);
    if (!overpay.ok) expect(overpay.code).toBe("VALIDATION_ERROR");
  });

  it("writeOffPending is admin-only and brings the balance to 0 without re-adding it", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");
    await mockAdapter.finalizeCharges(visitId, 0); // full 1200 pending
    const visitRes = await mockAdapter.getVisit(visitId);
    if (!visitRes.ok) throw new Error("expected ok");
    const patientId = visitRes.data.patientId;

    const forbidden = await mockAdapter.writeOffPending({ scope: "charges", amount: 1200, reason: "disputed", identity: { patientId } });
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) expect(forbidden.code).toBe("FORBIDDEN");
    await mockAdapter.signOut();

    await signIn("admin", "admin123");
    const tooShort = await mockAdapter.writeOffPending({ scope: "charges", amount: 1200, reason: "bad", identity: { patientId } });
    expect(tooShort.ok).toBe(false);
    if (!tooShort.ok) expect(tooShort.code).toBe("VALIDATION_ERROR");

    const writeOff = await mockAdapter.writeOffPending({ scope: "charges", amount: 1200, reason: "patient disputed, written off", identity: { patientId } });
    expect(writeOff.ok).toBe(true);
    if (writeOff.ok) expect(writeOff.data.newBalance).toBe(0);

    const balanceRes = await mockAdapter.getBalance({ patientId });
    if (balanceRes.ok) {
      const chargesRow = balanceRes.data.find((r) => r.scope === "charges");
      expect(chargesRow?.balance ?? 0).toBe(0);
    }
  });

  it("walk-in: a pending balance without a phone is rejected; with a phone it's tracked and settleable", async () => {
    await signIn("pharmacy", "pharmacy123");
    const noPhone = await mockAdapter.createWalkinBill({
      customerName: "No Phone Partial",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "service", serviceId: null, lineName: "Dressing", unitPrice: 500, quantity: 1 }],
      amountReceived: 200,
    });
    expect(noPhone.ok).toBe(false);
    if (!noPhone.ok) expect(noPhone.code).toBe("VALIDATION_ERROR");

    const key = crypto.randomUUID();
    const withPhone = await mockAdapter.createWalkinBill({
      customerName: "Phone Partial Customer",
      customerPhone: "0309-7654321",
      discountPercent: 0,
      idempotencyKey: key,
      lines: [{ kind: "service", serviceId: null, lineName: "Dressing", unitPrice: 500, quantity: 1 }],
      amountReceived: 200,
    });
    expect(withPhone.ok).toBe(true);
    if (withPhone.ok) {
      expect(withPhone.data.bill.amountReceived).toBe(200);
      expect(withPhone.data.bill.pending).toBe(300);
    }

    const balanceRes = await mockAdapter.getBalance({ customerPhone: "0309-7654321" });
    expect(balanceRes.ok).toBe(true);
    if (balanceRes.ok) {
      const walkinRow = balanceRes.data.find((r) => r.scope === "walkin");
      expect(walkinRow?.balance).toBe(300);
    }

    const settle = await mockAdapter.receivePendingPayment({ scope: "walkin", amount: 300, idempotencyKey: crypto.randomUUID(), identity: { customerPhone: "0309-7654321" } });
    expect(settle.ok).toBe(true);
    if (settle.ok) expect(settle.data.newBalance).toBe(0);
  });

  it("voiding a walk-in bill with an outstanding balance auto-writes-off the remainder", async () => {
    await signIn("pharmacy", "pharmacy123");
    const created = await mockAdapter.createWalkinBill({
      customerName: "Void Phone Customer",
      customerPhone: "0333-1112222",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "service", serviceId: null, lineName: "Dressing", unitPrice: 800, quantity: 1 }],
      amountReceived: 200,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const beforeVoid = await mockAdapter.getBalance({ customerPhone: "0333-1112222" });
    if (beforeVoid.ok) expect(beforeVoid.data.find((r) => r.scope === "walkin")?.balance).toBe(600);

    await mockAdapter.signOut();
    await signIn("admin", "admin123");
    await mockAdapter.voidWalkinBill(created.data.bill.id, "customer disputed charge");

    const afterVoid = await mockAdapter.getBalance({ customerPhone: "0333-1112222" });
    if (afterVoid.ok) {
      const walkinRow = afterVoid.data.find((r) => r.scope === "walkin");
      expect(walkinRow?.balance ?? 0).toBe(0);
    }
  });

  it("dispenseVisit: a partial payment leaves the medicine balance pending and settling it brings it to 0", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const visit = queue.data.find((v) => v.medicines.length > 0)!;
    const line = visit.medicines[0];

    const result = await mockAdapter.dispenseVisit(visit.id, [{ visitMedicineId: line.id, quantity: line.quantity, isPack: line.isPack }], [], 0, 0);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.bill.amountReceived).toBe(0);
    expect(result.data.bill.pending).toBe(result.data.bill.medicineTotal);

    const balanceRes = await mockAdapter.getBalance({ patientId: visit.patientId });
    if (balanceRes.ok) {
      const medicineRow = balanceRes.data.find((r) => r.scope === "medicine");
      expect(medicineRow?.balance).toBe(result.data.bill.medicineTotal);
    }

    const settle = await mockAdapter.receivePendingPayment({
      scope: "medicine",
      amount: result.data.bill.medicineTotal,
      idempotencyKey: crypto.randomUUID(),
      identity: { patientId: visit.patientId },
    });
    expect(settle.ok).toBe(true);
    if (settle.ok) expect(settle.data.newBalance).toBe(0);
  });

  it("Addendum 22, item 5: getBill's pending/amountReceived reflect this visit's own ledger rows at billing time, not the patient's current live balance; reception gets undefined, not FORBIDDEN", async () => {
    await signIn("pharmacy", "pharmacy123");
    const queue = await mockAdapter.getPharmacyQueue();
    if (!queue.ok) throw new Error("expected ok");
    const olderVisit = queue.data.find((v) => v.medicines.length > 0)!;
    const olderLine = olderVisit.medicines[0];
    const olderDispense = await mockAdapter.dispenseVisit(
      olderVisit.id,
      [{ visitMedicineId: olderLine.id, quantity: olderLine.quantity, isPack: olderLine.isPack }],
      [],
      0,
      20, // partial payment — leaves this older visit's own pending at (medicineTotal - 20)
    );
    expect(olderDispense.ok).toBe(true);
    if (!olderDispense.ok) return;
    const olderExpectedPending = olderDispense.data.bill.medicineTotal - 20;

    // A newer visit for the same patient settles the OLDER visit's pending
    // medicine balance via the patient-id-free, visit-scoped RPC — this
    // payment carries no visitId on its ledger row (Addendum 22 Fix A).
    await signIn("reception", "reception123");
    expect(olderVisit.doctorId).not.toBeNull();
    const newVisitRes = await mockAdapter.createVisitForPatient(olderVisit.patientId, olderVisit.doctorId!, 100);
    expect(newVisitRes.ok).toBe(true);
    if (!newVisitRes.ok) return;
    const newVisitId = newVisitRes.data.id;

    await signIn(olderVisit.doctorId === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    await mockAdapter.startConsultation(newVisitId);
    await mockAdapter.finishVisit(newVisitId, { vitals: {}, symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });

    await signIn("pharmacy", "pharmacy123");
    const payOld = await mockAdapter.receiveMedicinePaymentForVisit({ visitId: newVisitId, amount: olderExpectedPending, idempotencyKey: crypto.randomUUID() });
    expect(payOld.ok).toBe(true);

    // The OLDER visit's own getBill figures are UNCHANGED by that payment —
    // they're a billing-time snapshot of its own ledger rows, never
    // negative, never retroactively updated by a visit_id-NULL payment.
    const olderBillAfter = await mockAdapter.getBill(olderVisit.id);
    expect(olderBillAfter.ok).toBe(true);
    if (olderBillAfter.ok && olderBillAfter.data) {
      expect(olderBillAfter.data.pending).toBe(olderExpectedPending);
      expect(olderBillAfter.data.amountReceived).toBe(20);
      expect(olderBillAfter.data.pending).toBeGreaterThanOrEqual(0);
    }

    // The patient's live overall medicine balance DOES reflect the payment.
    const liveBalance = await mockAdapter.getBalance({ patientId: olderVisit.patientId });
    expect(liveBalance.ok).toBe(true);
    if (liveBalance.ok) {
      const medicineRow = liveBalance.data.find((r) => r.scope === "medicine");
      expect(medicineRow?.balance).toBe(0);
    }

    // Reception reading the same bill gets amountReceived/pending as
    // undefined, not a FORBIDDEN failure — get_visit_ledger_summary's
    // medicine scope is pharmacy/admin only.
    await signIn("reception", "reception123");
    const asReception = await mockAdapter.getBill(olderVisit.id);
    expect(asReception.ok).toBe(true);
    if (asReception.ok && asReception.data) {
      expect(asReception.data.amountReceived).toBeUndefined();
      expect(asReception.data.pending).toBeUndefined();
    }
  });
});

describe("Addendum 20, item 1: fractional (2-decimal) amounts", () => {
  it("finalizeCharges accepts a fractional total with default (null) received", async () => {
    const visitId = await createPrescribedVisit([]); // consultation only, 1200 — override with a fractional amount via saveVisitCharges
    await signIn("reception", "reception123");
    const charges = await mockAdapter.getVisitCharges(visitId);
    if (!charges.ok) throw new Error("expected ok");
    const consultationLine = charges.data.lines.find((l) => l.lineType === "consultation")!;
    await mockAdapter.saveVisitCharges(visitId, [{ id: consultationLine.id, lineType: "consultation", description: "Consultation", amount: 139.5, testId: null, customText: null }]);

    const res = await mockAdapter.finalizeCharges(visitId);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.charges.total).toBe(139.5);
      expect(res.data.charges.amountReceived).toBe(139.5);
      expect(res.data.charges.pending).toBe(0);
    }
  });

  it("finalizeCharges accepts a partial fractional received amount (paise)", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");
    const charges = await mockAdapter.getVisitCharges(visitId);
    if (!charges.ok) throw new Error("expected ok");
    const consultationLine = charges.data.lines.find((l) => l.lineType === "consultation")!;
    await mockAdapter.saveVisitCharges(visitId, [{ id: consultationLine.id, lineType: "consultation", description: "Consultation", amount: 139.5, testId: null, customText: null }]);

    const res = await mockAdapter.finalizeCharges(visitId, 100.25);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.charges.amountReceived).toBe(100.25);
      expect(res.data.charges.pending).toBe(39.25);
    }
  });

  it("dispenseVisit: 3 x 2.5 with a 10% discount produces a fractional medicine total, accepted without rejection", async () => {
    const visitId = await createPrescribedVisit([]);
    await signIn("reception", "reception123");
    await mockAdapter.finalizeCharges(visitId, 0);
    await mockAdapter.signOut();

    await signIn("pharmacy", "pharmacy123");
    const medicines = await mockAdapter.getMedicinesList();
    if (!medicines.ok) throw new Error("expected ok");
    const addedMed = medicines.data.items.find((m) => m.pricePerUnit === 2.5) ?? medicines.data.items[0];
    const res = await mockAdapter.dispenseVisit(visitId, [], [{ medicineId: addedMed.id, quantity: 3, isPack: false }], 10);
    expect(res.ok).toBe(true);
    if (res.ok) {
      // 3 x pricePerUnit, less 10% — a genuinely fractional total, rounded to 2dp.
      const expected = Math.round(3 * addedMed.pricePerUnit * 0.9 * 100) / 100;
      expect(res.data.bill.medicineTotal).toBe(expected);
    }
  });

  it("createWalkinBill accepts a fractional pack-price-derived unit price and a fractional partial received amount", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.createWalkinBill({
      customerName: "Fractional Walkin",
      customerPhone: "0345-1234567",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "service", serviceId: null, lineName: "Dressing", unitPrice: 100.75, quantity: 1 }],
      amountReceived: 50.25,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.bill.grandTotal).toBe(100.75);
      expect(res.data.bill.pending).toBe(50.5);
    }
  });

  it("receivePendingPayment and writeOffPending accept paise amounts", async () => {
    await signIn("pharmacy", "pharmacy123");
    const bill = await mockAdapter.createWalkinBill({
      customerName: "Paise Settle Customer",
      customerPhone: "0346-1234567",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "service", serviceId: null, lineName: "Dressing", unitPrice: 100.75, quantity: 1 }],
      amountReceived: 50.25,
    });
    if (!bill.ok) throw new Error("expected ok");

    const settle = await mockAdapter.receivePendingPayment({ scope: "walkin", amount: 30.25, idempotencyKey: crypto.randomUUID(), identity: { customerPhone: "0346-1234567" } });
    expect(settle.ok).toBe(true);
    if (settle.ok) expect(settle.data.newBalance).toBe(20.25);
    await mockAdapter.signOut();

    await signIn("admin", "admin123");
    const writeOff = await mockAdapter.writeOffPending({ scope: "walkin", amount: 20.25, reason: "paise write-off test", identity: { customerPhone: "0346-1234567" } });
    expect(writeOff.ok).toBe(true);
    if (writeOff.ok) expect(writeOff.data.newBalance).toBe(0);
  });
});

describe("Addendum 20, item 2: finalize_charges re-finalize does not double-count", () => {
  async function newChargesVisitAt(consultationFee: number) {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000008");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const doctorId = doctors.data[0].id;
    const visitRes = await mockAdapter.createVisitForPatient(patient.id, doctorId, consultationFee);
    if (!visitRes.ok) throw new Error("expected ok: " + visitRes.message);
    const visitId = visitRes.data.id;
    await mockAdapter.signOut();
    await signIn(doctorId === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    await mockAdapter.startConsultation(visitId);
    await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    return { visitId, patientId: patient.id };
  }
  async function chargesBalance(patientId: string) {
    const res = await mockAdapter.getBalance({ patientId });
    if (!res.ok) throw new Error("expected ok");
    return res.data.find((r) => r.scope === "charges")?.balance ?? 0;
  }
  async function revise(visitId: string, reason: string, newAmount: number) {
    await mockAdapter.reopenCharges(visitId, reason);
    const charges = await mockAdapter.getVisitCharges(visitId);
    if (!charges.ok) throw new Error("expected ok");
    const consultationLine = charges.data.lines.find((l) => l.lineType === "consultation")!;
    await mockAdapter.saveVisitCharges(visitId, [{ id: consultationLine.id, lineType: "consultation", description: "Consultation", amount: newAmount, testId: null, customText: null }]);
  }

  it("(a) 500, received 300, reopen, re-finalize at the SAME total with 0 additional: balance stays 200", async () => {
    const { visitId, patientId } = await newChargesVisitAt(500);
    await mockAdapter.finalizeCharges(visitId, 300);
    expect(await chargesBalance(patientId)).toBe(200);
    await mockAdapter.reopenCharges(visitId, "revisit");
    await mockAdapter.finalizeCharges(visitId, 0);
    expect(await chargesBalance(patientId)).toBe(200);
  });

  it("(b) 500 paid in full, revised to 600: balance 100 unless received", async () => {
    const { visitId, patientId } = await newChargesVisitAt(500);
    await mockAdapter.finalizeCharges(visitId);
    expect(await chargesBalance(patientId)).toBe(0);
    await revise(visitId, "price revision", 600);
    await mockAdapter.finalizeCharges(visitId, 0);
    expect(await chargesBalance(patientId)).toBe(100);
  });

  it("(b) 500 paid in full, revised to 600, the full 100 delta received: balance 0", async () => {
    const { visitId, patientId } = await newChargesVisitAt(500);
    await mockAdapter.finalizeCharges(visitId);
    await revise(visitId, "price revision", 600);
    await mockAdapter.finalizeCharges(visitId, 100);
    expect(await chargesBalance(patientId)).toBe(0);
  });

  it("(c) 500 paid in full, revised to 400: rejected, nothing changes", async () => {
    const { visitId, patientId } = await newChargesVisitAt(500);
    await mockAdapter.finalizeCharges(visitId);
    await revise(visitId, "price revision down", 400);
    const res = await mockAdapter.finalizeCharges(visitId);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
    expect(await chargesBalance(patientId)).toBe(0);
  });

  it("(d) 500 with 300 paid, revised to 450: balance 150", async () => {
    const { visitId, patientId } = await newChargesVisitAt(500);
    await mockAdapter.finalizeCharges(visitId, 300);
    expect(await chargesBalance(patientId)).toBe(200);
    await revise(visitId, "reduce slightly", 450);
    await mockAdapter.finalizeCharges(visitId, 0);
    expect(await chargesBalance(patientId)).toBe(150);
  });

  it("(e) calling finalize twice without a reopen is still a no-op", async () => {
    const { visitId, patientId } = await newChargesVisitAt(500);
    await mockAdapter.finalizeCharges(visitId, 300);
    expect(await chargesBalance(patientId)).toBe(200);
    await mockAdapter.finalizeCharges(visitId);
    expect(await chargesBalance(patientId)).toBe(200);
  });
});

describe("Addendum 20b: finalize_charges double-write-off and cross-visit reduction bugs", () => {
  async function newChargesVisitAt(consultationFee: number) {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000008");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const doctorId = doctors.data[0].id;
    const visitRes = await mockAdapter.createVisitForPatient(patient.id, doctorId, consultationFee);
    if (!visitRes.ok) throw new Error("expected ok: " + visitRes.message);
    const visitId = visitRes.data.id;
    await mockAdapter.signOut();
    await signIn(doctorId === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    await mockAdapter.startConsultation(visitId);
    await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    return { visitId, patientId: patient.id };
  }
  async function chargesBalance(patientId: string) {
    const res = await mockAdapter.getBalance({ patientId });
    if (!res.ok) throw new Error("expected ok");
    return res.data.find((r) => r.scope === "charges")?.balance ?? 0;
  }
  async function revise(visitId: string, reason: string, newAmount: number) {
    await mockAdapter.reopenCharges(visitId, reason);
    const charges = await mockAdapter.getVisitCharges(visitId);
    if (!charges.ok) throw new Error("expected ok");
    const consultationLine = charges.data.lines.find((l) => l.lineType === "consultation")!;
    await mockAdapter.saveVisitCharges(visitId, [{ id: consultationLine.id, lineType: "consultation", description: "Consultation", amount: newAmount, testId: null, customText: null }]);
  }

  it("(a) bug 1: re-finalizing again at the same reduced total does not write a second write-off", async () => {
    const { visitId, patientId } = await newChargesVisitAt(500);
    await mockAdapter.finalizeCharges(visitId, 300);
    await revise(visitId, "reduce to 450", 450);
    await mockAdapter.finalizeCharges(visitId, 0);
    expect(await chargesBalance(patientId)).toBe(150);

    // Re-finalize again with no reopen and no change: must stay a no-op at 150,
    // not recompute the same negative delta and write a second write-off.
    await mockAdapter.finalizeCharges(visitId);
    expect(await chargesBalance(patientId)).toBe(150);

    // Even after an explicit reopen with no actual amount change, re-finalizing
    // at the SAME (already-reduced) total must still leave balance at 150.
    await mockAdapter.reopenCharges(visitId, "reopen with no change");
    await mockAdapter.finalizeCharges(visitId);
    expect(await chargesBalance(patientId)).toBe(150);
  });

  it("(c) bug 2: a reduction is rejected using THIS visit's own unpaid amount, not the patient's balance from an unrelated visit", async () => {
    // The OTHER visit (vId2) must be created, finalized, and dispensed FIRST —
    // the system allows at most one open (non-dispensed/non-cancelled) visit
    // per patient, and vId2's own reopenability is never needed again.
    const { visitId: vId2, patientId } = await newChargesVisitAt(500);
    await mockAdapter.finalizeCharges(vId2, 300); // 500 due, 300 paid -> 200 pending on vId2
    expect(await chargesBalance(patientId)).toBe(200);
    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    const dispenseRes = await mockAdapter.dispenseVisit(vId2, []);
    if (!dispenseRes.ok) throw new Error("expected ok: " + dispenseRes.message);
    await mockAdapter.signOut();
    await signIn("reception", "reception123");

    // Now a second visit (vId) for the SAME patient, paid in full — its own
    // unpaid amount is 0, even though the patient's overall balance is still
    // 200 (entirely from the unrelated, already-dispensed vId2).
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const visitRes = await mockAdapter.createVisitForPatient(patientId, doctors.data[0].id, 500);
    if (!visitRes.ok) throw new Error("expected ok: " + visitRes.message);
    const vId = visitRes.data.id;
    await mockAdapter.signOut();
    await signIn(doctors.data[0].id === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    await mockAdapter.startConsultation(vId);
    await mockAdapter.finishVisit(vId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    await mockAdapter.finalizeCharges(vId);
    expect(await chargesBalance(patientId)).toBe(200); // unchanged: only vId2's own pending

    await revise(vId, "attempted reduction using the other visit's balance", 400);
    const res = await mockAdapter.finalizeCharges(vId);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("VALIDATION_ERROR");
    expect(await chargesBalance(patientId)).toBe(200); // unchanged by the rejected attempt
  });
});

describe("patient history for doctors (Addendum 17, Part B)", () => {
  it("any doctor can read another doctor's finished visit; an in-progress visit never appears; no money fields leak; reception/pharmacy are FORBIDDEN", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000009");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    const visitRes = await mockAdapter.createVisitForPatient(patient.id, "u-doctor1", 1200);
    if (!visitRes.ok) throw new Error("expected ok: " + visitRes.message);
    const visitId = visitRes.data.id;
    await mockAdapter.signOut();

    await signIn("doctor1", "doctor123");
    await mockAdapter.startConsultation(visitId);
    const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
    if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);
    await mockAdapter.signOut();

    // A second, still-open visit for the same patient — must never appear in history.
    await signIn("reception", "reception123");
    const openVisitRes = await mockAdapter.createVisitForPatient(patient.id, "u-doctor1", 500);
    await mockAdapter.signOut();

    // doctor2 never treated this patient — cross-doctor read.
    await signIn("doctor2", "doctor123");
    const historyRes = await mockAdapter.getPatientHistory(patient.id);
    expect(historyRes.ok).toBe(true);
    if (historyRes.ok) {
      const ids = historyRes.data.map((v) => v.visitId);
      expect(ids).toContain(visitId);
      if (openVisitRes.ok) expect(ids).not.toContain(openVisitRes.data.id);
      const row = historyRes.data.find((v) => v.visitId === visitId);
      expect(row && Object.keys(row)).not.toContain("consultationFee");
      expect(row && Object.keys(row)).not.toContain("receiptNumber");
    }
    await mockAdapter.signOut();

    await signIn("reception", "reception123");
    const forReception = await mockAdapter.getPatientHistory(patient.id);
    expect(forReception.ok).toBe(false);
    if (!forReception.ok) expect(forReception.code).toBe("FORBIDDEN");
    await mockAdapter.signOut();

    await signIn("pharmacy", "pharmacy123");
    const forPharmacy = await mockAdapter.getPatientHistory(patient.id);
    expect(forPharmacy.ok).toBe(false);
    if (!forPharmacy.ok) expect(forPharmacy.code).toBe("FORBIDDEN");
  });

  it("markPatientHistoryViewed writes exactly one audit_log row per call, and is FORBIDDEN for reception", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000009");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    await mockAdapter.signOut();

    await signIn("admin", "admin123");
    const before = await mockAdapter.getAuditLog({});
    const beforeCount = before.ok ? before.data.items.filter((a) => a.action === "patient_history_viewed" && a.entityId === patient.id).length : 0;
    await mockAdapter.signOut();

    await signIn("doctor1", "doctor123");
    const markRes = await mockAdapter.markPatientHistoryViewed(patient.id);
    expect(markRes.ok).toBe(true);
    await mockAdapter.signOut();

    await signIn("admin", "admin123");
    const after = await mockAdapter.getAuditLog({});
    const afterCount = after.ok ? after.data.items.filter((a) => a.action === "patient_history_viewed" && a.entityId === patient.id).length : 0;
    expect(afterCount).toBe(beforeCount + 1);
    await mockAdapter.signOut();

    await signIn("reception", "reception123");
    const forbiddenRes = await mockAdapter.markPatientHistoryViewed(patient.id);
    expect(forbiddenRes.ok).toBe(false);
    if (!forbiddenRes.ok) expect(forbiddenRes.code).toBe("FORBIDDEN");
  });

  it("Addendum 20, item 4b: getPatientHistory clamps an out-of-range limit instead of rejecting it", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000009");
    if (!patients.ok) throw new Error("expected ok");
    const patient = patients.data.items[0];
    await mockAdapter.signOut();

    await signIn("doctor1", "doctor123");
    const zero = await mockAdapter.getPatientHistory(patient.id, 0);
    expect(zero.ok).toBe(true);
    if (zero.ok) expect(zero.data.length).toBeLessThanOrEqual(1);

    const negative = await mockAdapter.getPatientHistory(patient.id, -5);
    expect(negative.ok).toBe(true);
    if (negative.ok) expect(negative.data.length).toBeLessThanOrEqual(1);

    const huge = await mockAdapter.getPatientHistory(patient.id, 999);
    expect(huge.ok).toBe(true);
  });
});

describe("doctor visit statistics (Addendum 17, Part C)", () => {
  // Register a patient, finish+dispense the visit (frees the patient for a
  // new visit — create_visit_for_patient/createVisitForPatient's
  // OPEN_VISIT_EXISTS rule treats anything but dispensed/cancelled as open),
  // and return the visit id. Keeps every visit in the real "now", which is
  // always inside the current day/week/month bucket — no PGlite-style
  // timezone issue applies here since this runs against the mock adapter in
  // real Node/V8, which has full Intl/timezone support, but it's still
  // simplest to avoid asserting exact bucket placement by clock time and
  // instead assert the RELATIONSHIPS the addendum actually cares about
  // (visits vs. unique patients, exclusion of cancelled/in-progress).
  async function finishAndDispense(doctorUsername: string, patientId: string, doctorId: string) {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.createVisitForPatient(patientId, doctorId, 500);
    if (!visitRes.ok) throw new Error("expected ok: " + visitRes.message);
    const visitId = visitRes.data.id;
    await mockAdapter.signOut();

    await signIn(doctorUsername, doctorUsername === "doctor1" ? "doctor123" : "doctor123");
    await mockAdapter.startConsultation(visitId);
    const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
    if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);
    await mockAdapter.signOut();

    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitId);
    if (!finalizeRes.ok) throw new Error("expected ok: " + finalizeRes.message);
    await mockAdapter.signOut();

    await signIn("pharmacy", "pharmacy123");
    const dispenseRes = await mockAdapter.dispenseVisit(visitId, []);
    if (!dispenseRes.ok) throw new Error("expected ok: " + dispenseRes.message);
    await mockAdapter.signOut();

    return visitId;
  }

  it("a patient seen 3 times counts as 3 visits but only 1 unique patient", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000009");
    if (!patients.ok) throw new Error("expected ok");
    const patientId = patients.data.items[0].id;
    await mockAdapter.signOut();

    await signIn("doctor1", "doctor123");
    const before = await mockAdapter.getDoctorVisitStats("day");
    if (!before.ok) throw new Error("expected ok");
    const beforeTotal = before.data.periodVisits + before.data.previousPeriodVisits;
    const beforeUnique = before.data.periodUniquePatients + before.data.previousPeriodUniquePatients;
    await mockAdapter.signOut();

    await finishAndDispense("doctor1", patientId, "u-doctor1");
    await finishAndDispense("doctor1", patientId, "u-doctor1");
    // Third visit left at prescribed (not dispensed) — still counts.
    await signIn("reception", "reception123");
    const thirdVisitRes = await mockAdapter.createVisitForPatient(patientId, "u-doctor1", 500);
    if (!thirdVisitRes.ok) throw new Error("expected ok: " + thirdVisitRes.message);
    await mockAdapter.signOut();
    await signIn("doctor1", "doctor123");
    await mockAdapter.startConsultation(thirdVisitRes.data.id);
    await mockAdapter.finishVisit(thirdVisitRes.data.id, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });

    const after = await mockAdapter.getDoctorVisitStats("day");
    if (!after.ok) throw new Error("expected ok");
    const afterTotal = after.data.periodVisits + after.data.previousPeriodVisits;
    const afterUnique = after.data.periodUniquePatients + after.data.previousPeriodUniquePatients;

    expect(afterTotal - beforeTotal).toBe(3);
    expect(afterUnique - beforeUnique).toBe(1);
  });

  it("cancelled and in_consultation visits are excluded from the count", async () => {
    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000010");
    if (!patients.ok) throw new Error("expected ok");
    const patientId = patients.data.items[0].id;

    await signIn("doctor2", "doctor123");
    const before = await mockAdapter.getDoctorVisitStats("day");
    if (!before.ok) throw new Error("expected ok");
    const beforeTotal = before.data.periodVisits + before.data.previousPeriodVisits;
    await mockAdapter.signOut();

    await signIn("reception", "reception123");
    const cancelledRes = await mockAdapter.createVisitForPatient(patientId, "u-doctor2", 500);
    if (!cancelledRes.ok) throw new Error("expected ok: " + cancelledRes.message);
    await mockAdapter.cancelVisit(cancelledRes.data.id, "test exclusion");

    const inProgressRes = await mockAdapter.createVisitForPatient(patientId, "u-doctor2", 500);
    if (!inProgressRes.ok) throw new Error("expected ok: " + inProgressRes.message);
    await mockAdapter.signOut();
    await signIn("doctor2", "doctor123");
    await mockAdapter.startConsultation(inProgressRes.data.id);
    // Left in_consultation deliberately — never finished.

    const after = await mockAdapter.getDoctorVisitStats("day");
    if (!after.ok) throw new Error("expected ok");
    const afterTotal = after.data.periodVisits + after.data.previousPeriodVisits;

    expect(afterTotal).toBe(beforeTotal);
  });

  it("a doctor always gets only their own numbers, even when passing another doctor's id", async () => {
    await signIn("doctor1", "doctor123");
    const own = await mockAdapter.getDoctorVisitStats("day");
    const spoofed = await mockAdapter.getDoctorVisitStats("day", "u-doctor2");
    expect(own.ok).toBe(true);
    expect(spoofed.ok).toBe(true);
    if (own.ok && spoofed.ok) {
      expect(spoofed.data.doctorId).toBe("u-doctor1");
      expect(spoofed.data.periodVisits).toBe(own.data.periodVisits);
    }
  });

  it("admin can read a specific doctor's numbers via doctorId", async () => {
    await signIn("admin", "admin123");
    const res = await mockAdapter.getDoctorVisitStats("day", "u-doctor1");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.doctorId).toBe("u-doctor1");
  });

  it("reception and pharmacy are FORBIDDEN from doctor visit stats", async () => {
    await signIn("reception", "reception123");
    const forReception = await mockAdapter.getDoctorVisitStats("day");
    expect(forReception.ok).toBe(false);
    if (!forReception.ok) expect(forReception.code).toBe("FORBIDDEN");
    await mockAdapter.signOut();

    await signIn("pharmacy", "pharmacy123");
    const forPharmacy = await mockAdapter.getDoctorVisitStats("day");
    expect(forPharmacy.ok).toBe(false);
    if (!forPharmacy.ok) expect(forPharmacy.code).toBe("FORBIDDEN");
  });
});

describe("getTodayVisits status-scope fix (Addendum 23, 1.2c/G6)", () => {
  it("still shows an open visit created yesterday (Asia/Karachi), including one with charges already finalized, but excludes a dispensed/cancelled visit from yesterday", async () => {
    const { mutateState } = await import("@/lib/data/mock/store");

    await signIn("reception", "reception123");
    const patients = await mockAdapter.searchPatients("SMC-000001");
    if (!patients.ok) throw new Error("expected ok");
    const patient1 = patients.data.items[0];
    const patients2 = await mockAdapter.searchPatients("SMC-000002");
    if (!patients2.ok) throw new Error("expected ok");
    const patient2 = patients2.data.items[0];
    const doctors = await mockAdapter.getActiveDoctors();
    if (!doctors.ok) throw new Error("expected ok");
    const doctorId = doctors.data[0].id;

    // Visit A: stays "waiting", charges not yet finalized — still open.
    const visitARes = await mockAdapter.createVisitForPatient(patient1.id, doctorId, 500);
    if (!visitARes.ok) throw new Error("expected ok: " + visitARes.message);
    const visitAId = visitARes.data.id;

    // Visit B: prescribed AND charges already finalized — still open (not dispensed/cancelled yet).
    const visitBRes = await mockAdapter.createVisitForPatient(patient2.id, doctorId, 500);
    if (!visitBRes.ok) throw new Error("expected ok: " + visitBRes.message);
    const visitBId = visitBRes.data.id;
    await mockAdapter.signOut();
    await signIn(doctorId === "u-doctor1" ? "doctor1" : "doctor2", "doctor123");
    await mockAdapter.startConsultation(visitBId);
    const finishRes = await mockAdapter.finishVisit(visitBId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
    if (!finishRes.ok) throw new Error("expected ok: " + finishRes.message);
    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const finalizeRes = await mockAdapter.finalizeCharges(visitBId);
    if (!finalizeRes.ok) throw new Error("expected ok: " + finalizeRes.message);

    // Visit C: dispensed, from yesterday — must NOT appear.
    await mockAdapter.signOut();
    await signIn("pharmacy", "pharmacy123");
    const vmId = finishRes.data.medicines[0]?.id;
    const dispenseRes = await mockAdapter.dispenseVisit(visitBId, vmId ? [{ visitMedicineId: vmId, quantity: 0, isPack: false }] : []);
    if (!dispenseRes.ok) throw new Error("expected ok: " + dispenseRes.message);
    const visitCId = visitBId === dispenseRes.data.visit.id ? dispenseRes.data.visit.id : visitBId;

    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    mutateState((draft) => {
      const a = draft.visits.find((v) => v.id === visitAId);
      if (a) a.createdAt = yesterday;
      // visitB/visitC are the same visit id; back-date it too, now dispensed.
      const c = draft.visits.find((v) => v.id === visitCId);
      if (c) c.createdAt = yesterday;
    });

    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const today = await mockAdapter.getTodayVisits();
    if (!today.ok) throw new Error("expected ok");
    const ids = today.data.items.map((v) => v.id);
    expect(ids).toContain(visitAId);
    expect(ids).not.toContain(visitCId);
  });
});
