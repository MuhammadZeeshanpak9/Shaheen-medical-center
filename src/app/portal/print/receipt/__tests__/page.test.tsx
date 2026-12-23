// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";

let currentVisitId = "";
vi.mock("next/navigation", () => ({
  useParams: () => ({ visitId: currentVisitId }),
}));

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

async function makeDispensedVisit(phone: string) {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "Pharmacy Receipt Test Patient",
    phone,
    doctorId: "u-doctor1",
    consultationFee: 500,
  });
  if (!visitRes.ok) throw new Error("expected ok");
  const visitId = visitRes.data.visit.id;

  await signIn("doctor1", "doctor123");
  await mockAdapter.startConsultation(visitId);
  const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
  if (!finishRes.ok) throw new Error(`finish failed: ${finishRes.message}`);

  await signIn("pharmacy", "pharmacy123");
  const dispenseRes = await mockAdapter.dispenseVisit(visitId, [], [], 0, 0);
  if (!dispenseRes.ok) throw new Error(`dispense failed: ${dispenseRes.message}`);
  return visitId;
}

async function makeDispensedVisitWithPendingMedicine(phone: string) {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "Pharmacy Receipt Pending Test Patient",
    phone,
    doctorId: "u-doctor1",
    consultationFee: 500,
  });
  if (!visitRes.ok) throw new Error("expected ok");
  const visitId = visitRes.data.visit.id;

  await signIn("doctor1", "doctor123");
  await mockAdapter.startConsultation(visitId);
  const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
  if (!finishRes.ok) throw new Error(`finish failed: ${finishRes.message}`);

  await signIn("reception", "reception123");
  const finalizeRes = await mockAdapter.finalizeCharges(visitId);
  if (!finalizeRes.ok) throw new Error(`finalize failed: ${finalizeRes.message}`);

  await signIn("pharmacy", "pharmacy123");
  const medsRes = await mockAdapter.searchMedicines("Panadol 500");
  if (!medsRes.ok) throw new Error("expected ok");
  const med = medsRes.data.items[0];

  const dispenseRes = await mockAdapter.dispenseVisit(visitId, [], [{ medicineId: med.id, quantity: 2, isPack: false }], 1, 0);
  if (!dispenseRes.ok) throw new Error(`dispense failed: ${dispenseRes.message}`);
  return visitId;
}

describe("Pharmacy thermal receipt page (Addendum 22, item 4 — restricted to pharmacy/admin, no misleading Consultation line)", () => {
  it("reception cannot load this route — gets a forbidden message, not the receipt", async () => {
    currentVisitId = await makeDispensedVisit("0311-9600001");
    await signIn("reception", "reception123");

    const ReceiptPrintPage = (await import("@/app/portal/print/receipt/[visitId]/page")).default;
    render(<ReceiptPrintPage />);

    await screen.findByText(/only available to pharmacy and admin/i);
    expect(screen.queryByText(/Receipt #/i)).not.toBeInTheDocument();
  });

  it("pharmacy's view has no Consultation line and no patient phone/age/address anywhere in the DOM", async () => {
    currentVisitId = await makeDispensedVisit("0311-9600002");
    await signIn("pharmacy", "pharmacy123");

    const ReceiptPrintPage = (await import("@/app/portal/print/receipt/[visitId]/page")).default;
    render(<ReceiptPrintPage />);

    await screen.findByText(/Receipt #/i);
    expect(screen.queryByText(/^Consultation$/i)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/0311-9600002/);
    expect(document.body.textContent).not.toMatch(/\bAge\b/i);
  });

  it("Addendum 27: pharmacy's pending block (if shown) is labelled 'Pending at billing'/'Received', not 'Medicine pending at billing' (the ledger total now includes tests, not medicines alone)", async () => {
    currentVisitId = await makeDispensedVisitWithPendingMedicine("0311-9600003");
    await signIn("pharmacy", "pharmacy123");

    const ReceiptPrintPage = (await import("@/app/portal/print/receipt/[visitId]/page")).default;
    render(<ReceiptPrintPage />);

    await screen.findByText(/^Pending at billing$/i);
    expect(screen.getByText(/^Received$/i)).toBeInTheDocument();
    expect(screen.queryByText(/Medicine pending at billing/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Medicine received/i)).not.toBeInTheDocument();
  });
});
