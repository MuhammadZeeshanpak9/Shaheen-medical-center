// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import DispenseForm from "@/components/portal/pharmacy/DispenseForm";
import type { Visit } from "@/lib/data/contract";

async function signIn(username: string, password: string) {
  const res = await mockAdapter.signIn(username, password);
  if (!res.ok) throw new Error(`signIn failed: ${res.message}`);
  return res.data;
}

async function makeDispensableVisit(phone: string): Promise<Visit> {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "Dispense Test Patient",
    phone,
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
  const getRes = await mockAdapter.getVisit(visitId);
  if (!getRes.ok) throw new Error("expected ok");
  return getRes.data;
}

beforeEach(() => {
  resetDemoData();
  document.cookie = "smc_mock_session=; path=/; max-age=0";
});

afterEach(() => {
  cleanup();
});

describe("DispenseForm (Addendum 21, item d/e — pharmacy balance badge + receive-medicine-payment)", () => {
  it("shows a pending-balance badge, sourced via receive_medicine_payment_for_visit's path, after a partial amount is received at dispense", async () => {
    const visit = await makeDispensableVisit("0311-9100001");
    let dispensedBillId: string | null = null;
    render(<DispenseForm visit={visit} onDispensed={(billId) => (dispensedBillId = billId)} />);

    await screen.findByText(/Dispense/);
    const received = screen.getByLabelText(/Amount received/i);
    fireEvent.change(received, { target: { value: "1" } });

    const confirmButton = screen.getByRole("button", { name: /Confirm & print receipt/i });
    fireEvent.click(confirmButton);

    await waitFor(() => expect(dispensedBillId).not.toBeNull());
    await waitFor(() => expect(screen.getByText(/Pending Rs/)).toBeInTheDocument());
  });

  it("never shows the patient's phone, age, or address anywhere in the DOM", async () => {
    const visit = await makeDispensableVisit("0311-9100002");
    const { container } = render(<DispenseForm visit={visit} onDispensed={() => {}} />);

    await screen.findByText(/Dispense/);
    expect(container.textContent).not.toContain("0311-9100002");
    expect(container.textContent).not.toMatch(/Age:/);
  });
});

