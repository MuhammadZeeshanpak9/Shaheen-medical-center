// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import AdminAuditPage from "@/app/portal/admin/audit/page";

async function signIn(username: string, password: string) {
  const res = await mockAdapter.signIn(username, password);
  if (!res.ok) throw new Error(`signIn failed: ${res.message}`);
  return res.data;
}

beforeEach(() => {
  resetDemoData();
  document.cookie = "smc_mock_session=; path=/; max-age=0";
});

afterEach(() => {
  cleanup();
});

/**
 * Addendum 23, Phase 2, Stage 6: the admin audit page now reads via
 * listAuditLogReadable (readable entity descriptions, human action labels,
 * raw ids only behind an expandable row) instead of getAuditLog's raw
 * entityType/entityId/action strings.
 */
async function seedDispenseWithOverride(): Promise<string> {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "Audit Page Patient",
    phone: "0311-9200001",
    doctorId: "u-doctor1",
    consultationFee: 500,
  });
  if (!visitRes.ok) throw new Error("expected ok");
  const visitId = visitRes.data.visit.id;

  const medicinesRes = await mockAdapter.getMedicinesList({ pageSize: 10 });
  if (!medicinesRes.ok) throw new Error("expected ok");
  const medicineId = medicinesRes.data.items.find((m) => m.code === "MED001")!.id;

  await signIn("doctor1", "doctor123");
  await mockAdapter.startConsultation(visitId);
  const finishRes = await mockAdapter.finishVisit(visitId, {
    symptomIds: [],
    diagnosisIds: [],
    testIds: [],
    medicines: [{ medicineId, customText: null, quantity: 1, isPack: false }],
  });
  if (!finishRes.ok) throw new Error(`finish failed: ${finishRes.message}`);

  await signIn("reception", "reception123");
  const finalizeRes = await mockAdapter.finalizeCharges(visitId, 0);
  if (!finalizeRes.ok) throw new Error(`finalize failed: ${finalizeRes.message}`);

  await signIn("pharmacy", "pharmacy123");
  const dispenseRes = await mockAdapter.dispenseVisit(visitId, [{ visitMedicineId: finishRes.data.medicines[0].id, quantity: 1, isPack: false, unitPrice: 5 }]);
  if (!dispenseRes.ok) throw new Error(`dispense failed: ${dispenseRes.message}`);
  return visitId;
}

describe("AdminAuditPage (Addendum 23, Phase 2, Stage 6 — readable audit log)", () => {
  it("shows a human action label and a readable entity description instead of raw action/entityId strings", async () => {
    const visitId = await seedDispenseWithOverride();
    await signIn("admin", "admin123");
    render(<AdminAuditPage />);

    await screen.findByText("Dispense price override");
    expect(screen.getAllByText(/Visit — Audit Page Patient/).length).toBeGreaterThan(0);
    // The raw uuid must not appear in the collapsed row's visible text.
    expect(screen.queryByText(visitId)).not.toBeInTheDocument();
  });

  it("reveals the raw entity id and details only after clicking the row to expand it", async () => {
    const visitId = await seedDispenseWithOverride();
    await signIn("admin", "admin123");
    render(<AdminAuditPage />);

    const row = await screen.findByText("Dispense price override");
    expect(screen.queryByText(new RegExp(visitId))).not.toBeInTheDocument();

    fireEvent.click(row.closest("tr")!);

    await waitFor(() => expect(screen.getByText(new RegExp(visitId))).toBeInTheDocument());
  });

  it("shows Visit dispensed with a human label for the plain dispense action", async () => {
    await seedDispenseWithOverride();
    await signIn("admin", "admin123");
    render(<AdminAuditPage />);

    await screen.findByText("Visit dispensed");
  });
});
