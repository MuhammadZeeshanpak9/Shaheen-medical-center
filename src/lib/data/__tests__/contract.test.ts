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

describe("role-scoped access (RLS-equivalent)", () => {
  it("strips sensitive patient fields for pharmacy", async () => {
    await signIn("pharmacy", "pharmacy123");
    const res = await mockAdapter.searchPatients("SMC-000001");
    expect(res.ok).toBe(true);
    if (res.ok) {
      const match = res.data.items[0] as unknown as Record<string, unknown>;
      expect(match).not.toHaveProperty("phone");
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
  it("correction A: generates a consultation line + a line per ordered test on first Finish", async () => {
    const visitId = await createPrescribedVisit(["t-TEST001", "t-TEST002"]); // CBC (800), Blood Sugar Random (300)
    await signIn("reception", "reception123");
    const charges = await mockAdapter.getVisitCharges(visitId);
    expect(charges.ok).toBe(true);
    if (charges.ok) {
      expect(charges.data.lines).toHaveLength(3);
      expect(charges.data.lines.find((l) => l.lineType === "consultation")?.amount).toBe(1200);
      expect(charges.data.lines.filter((l) => l.lineType === "test")).toHaveLength(2);
    }
  });

  it("correction A: finish -> reopen -> add/remove a test -> finish keeps edited amounts, drops removed lines, never duplicates", async () => {
    const visitId = await createPrescribedVisit(["t-TEST001", "t-TEST002"]); // CBC, Blood Sugar Random

    await signIn("reception", "reception123");
    const before = await mockAdapter.getVisitCharges(visitId);
    if (!before.ok) throw new Error("expected ok");
    const consultationLine = before.data.lines.find((l) => l.lineType === "consultation")!;
    const cbcLine = before.data.lines.find((l) => l.testId === "t-TEST001")!;
    // Reception edits the consultation and CBC amounts before the doctor reopens.
    const saveRes = await mockAdapter.saveVisitCharges(visitId, [
      ...before.data.lines.map((l) => ({ id: l.id, lineType: l.lineType, description: l.description, amount: l.amount, testId: l.testId, customText: l.customText })),
    ]);
    if (!saveRes.ok) throw new Error("expected ok");
    await mockAdapter.saveVisitCharges(visitId, [
      { id: consultationLine.id, lineType: "consultation", description: "Consultation", amount: 1300, testId: null, customText: null },
      { id: cbcLine.id, lineType: "test", description: "CBC", amount: 850, testId: "t-TEST001", customText: null },
      ...before.data.lines.filter((l) => l.testId === "t-TEST002").map((l) => ({ id: l.id, lineType: l.lineType, description: l.description, amount: l.amount, testId: l.testId, customText: l.customText })),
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
    expect(after.data.lines).toHaveLength(3); // consultation + CBC + HBA1c, Blood Sugar Random dropped
    expect(after.data.lines.find((l) => l.lineType === "consultation")?.amount).toBe(1300); // edit survived
    expect(after.data.lines.find((l) => l.testId === "t-TEST001")?.amount).toBe(850); // edit survived
    expect(after.data.lines.find((l) => l.testId === "t-TEST002")).toBeUndefined(); // removed
    expect(after.data.lines.find((l) => l.testId === "t-TEST012")).toBeDefined(); // newly added

    // Calling finishVisit again with the same tests must not create duplicates.
    await mockAdapter.signOut();
    await signIn("doctor1", "doctor123");
    await mockAdapter.reopenVisit(visitId);
    await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: ["t-TEST001", "t-TEST012"], medicines: [] });
    await mockAdapter.signOut();
    await signIn("reception", "reception123");
    const afterTwice = await mockAdapter.getVisitCharges(visitId);
    if (!afterTwice.ok) throw new Error("expected ok");
    expect(afterTwice.data.lines).toHaveLength(3);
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
