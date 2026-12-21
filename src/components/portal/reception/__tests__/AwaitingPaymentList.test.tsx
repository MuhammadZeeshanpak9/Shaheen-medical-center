// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import AwaitingPaymentList from "@/components/portal/reception/AwaitingPaymentList";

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

async function makeFinalizedUnpaidVisit(phone: string, name: string, fee: number) {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({ fullName: name, phone, doctorId: "u-doctor1", consultationFee: fee });
  if (!visitRes.ok) throw new Error("expected ok");
  const visitId = visitRes.data.visit.id;

  await signIn("doctor1", "doctor123");
  await mockAdapter.startConsultation(visitId);
  const finishRes = await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
  if (!finishRes.ok) throw new Error(`finish failed: ${finishRes.message}`);

  await signIn("reception", "reception123");
  const finalizeRes = await mockAdapter.finalizeCharges(visitId, 0);
  if (!finalizeRes.ok) throw new Error(`finalize failed: ${finalizeRes.message}`);
  return { visitId, patientId: visitRes.data.patient.id };
}

describe("AwaitingPaymentList (Addendum 23, Stage 2.2(c))", () => {
  it("shows the empty state when nobody owes a charges balance", async () => {
    await signIn("reception", "reception123");
    render(<AwaitingPaymentList />);
    await screen.findByText(/No patients are awaiting a charges payment/i);
  });

  it("lists a patient with an outstanding charges balance, and Receive payment brings it to 0 and removes the row", async () => {
    await makeFinalizedUnpaidVisit("0311-9700001", "Awaiting Payment Patient", 500);
    render(<AwaitingPaymentList />);

    await screen.findByText("Awaiting Payment Patient", { exact: false });
    expect(screen.getByText("500")).toBeInTheDocument();

    const amountInput = screen.getByRole("spinbutton");
    expect(amountInput).toHaveValue(500);
    fireEvent.click(screen.getByRole("button", { name: /Receive payment/i }));

    await waitFor(() => expect(screen.queryByText("Awaiting Payment Patient", { exact: false })).not.toBeInTheDocument());
    await screen.findByText(/No patients are awaiting a charges payment/i);
  });

  it("never shows a scope-'medicine' or walk-in balance, only 'charges'", async () => {
    // A walk-in bill with a pending balance must never surface here — this
    // list is strictly patient-level 'charges' scope.
    await signIn("pharmacy", "pharmacy123");
    const walkinRes = await mockAdapter.createWalkinBill({
      customerName: "Walkin Customer",
      customerPhone: "0333-9700002",
      discountPercent: 0,
      idempotencyKey: crypto.randomUUID(),
      lines: [{ kind: "service", serviceId: null, lineName: "Dressing", unitPrice: 300, quantity: 1 }],
      amountReceived: 0,
    });
    if (!walkinRes.ok) throw new Error("expected ok");

    await signIn("reception", "reception123");
    render(<AwaitingPaymentList />);
    await screen.findByText(/No patients are awaiting a charges payment/i);
    expect(screen.queryByText("Walkin Customer", { exact: false })).not.toBeInTheDocument();
  });
});
