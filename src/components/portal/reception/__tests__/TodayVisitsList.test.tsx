// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import TodayVisitsList from "@/components/portal/reception/TodayVisitsList";

async function signIn(username: string, password: string) {
  const res = await mockAdapter.signIn(username, password);
  if (!res.ok) throw new Error(`signIn failed: ${res.message}`);
  return res.data;
}

beforeEach(() => {
  resetDemoData();
  document.cookie = "smc_mock_session=; path=/; max-age=0";
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("TodayVisitsList (Addendum 21, item k — reassignVisit UI)", () => {
  it("shows a Reassign control only for a waiting visit, and reassigning changes the visit's doctor", async () => {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "Reassign Test Patient",
      phone: "0311-9500001",
      doctorId: "u-doctor1",
      consultationFee: 500,
    });
    if (!visitRes.ok) throw new Error("expected ok");

    render(<TodayVisitsList />);
    await screen.findByText("Reassign Test Patient", { exact: false });

    const reassignButton = screen.getByRole("button", { name: /Reassign/i });
    fireEvent.click(reassignButton);

    const select = await screen.findByRole("combobox");
    fireEvent.change(select, { target: { value: "u-doctor2" } });

    await waitFor(async () => {
      const getRes = await mockAdapter.getVisit(visitRes.data.visit.id);
      if (!getRes.ok) throw new Error("expected ok");
      expect(getRes.data.doctorId).toBe("u-doctor2");
    });
  });

  it("shows no Reassign control once the visit has moved past waiting", async () => {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "No Reassign Patient",
      phone: "0311-9500002",
      doctorId: "u-doctor1",
      consultationFee: 500,
    });
    if (!visitRes.ok) throw new Error("expected ok");

    await signIn("doctor1", "doctor123");
    await mockAdapter.startConsultation(visitRes.data.visit.id);

    await signIn("reception", "reception123");
    render(<TodayVisitsList />);
    await screen.findByText("No Reassign Patient", { exact: false });
    expect(screen.queryByRole("button", { name: /Reassign/i })).not.toBeInTheDocument();
  });
});

describe("TodayVisitsList (Addendum 23, Stage 2.2(a) — 'Rs X due' chip)", () => {
  async function makeFinalizedUnpaidVisit(phone: string) {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "Charges Due Patient",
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
    const finalizeRes = await mockAdapter.finalizeCharges(visitId, 0); // nothing received -> fully pending
    if (!finalizeRes.ok) throw new Error(`finalize failed: ${finalizeRes.message}`);
    return visitId;
  }

  it("shows a 'Pending Rs N' chip for a patient with an outstanding charges balance", async () => {
    await makeFinalizedUnpaidVisit("0311-9600001");
    render(<TodayVisitsList />);
    await screen.findByText("Charges Due Patient", { exact: false });
    await waitFor(() => expect(screen.getByText(/Pending Rs 500/i)).toBeInTheDocument());
  });

  it("shows no chip for a patient with no outstanding balance", async () => {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "No Balance Patient",
      phone: "0311-9600002",
      doctorId: "u-doctor1",
      consultationFee: 500,
    });
    if (!visitRes.ok) throw new Error("expected ok");

    render(<TodayVisitsList />);
    await screen.findByText("No Balance Patient", { exact: false });
    await waitFor(() => expect(screen.queryByText(/Pending Rs/i)).not.toBeInTheDocument());
  });
});

describe("TodayVisitsList (Addendum 23, Stage 3.3 — inline-confirm Cancel)", () => {
  it("rejects a reason under 5 characters without calling cancelVisit", async () => {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "Cancel Reason Patient",
      phone: "0311-9700001",
      doctorId: "u-doctor1",
      consultationFee: 500,
    });
    if (!visitRes.ok) throw new Error("expected ok");

    render(<TodayVisitsList />);
    const nameCell = await screen.findByText("Cancel Reason Patient", { exact: false });
    const row = within(nameCell.closest("tr")!);
    fireEvent.click(row.getByRole("button", { name: "Cancel" }));

    const input = row.getByPlaceholderText(/Reason/i);
    fireEvent.change(input, { target: { value: "bad" } });
    expect(row.getByText(/at least 5 characters/i)).toBeInTheDocument();
    expect(row.getByRole("button", { name: "Confirm cancel" })).toBeDisabled();

    const res = await mockAdapter.getVisit(visitRes.data.visit.id);
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.status).toBe("waiting");
  });

  it("cancels the visit and updates its status chip once a valid reason is confirmed", async () => {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "Cancel Success Patient",
      phone: "0311-9700002",
      doctorId: "u-doctor1",
      consultationFee: 500,
    });
    if (!visitRes.ok) throw new Error("expected ok");

    render(<TodayVisitsList />);
    const nameCell = await screen.findByText("Cancel Success Patient", { exact: false });
    const row = within(nameCell.closest("tr")!);
    fireEvent.click(row.getByRole("button", { name: "Cancel" }));
    fireEvent.change(row.getByPlaceholderText(/Reason/i), { target: { value: "Patient left" } });
    fireEvent.click(row.getByRole("button", { name: "Confirm cancel" }));

    // Same-day visits stay listed regardless of status (Addendum 23, 1.2c/G6)
    // — the row persists but its status chip flips to Cancelled and the
    // inline cancel UI closes, rather than the row disappearing.
    await waitFor(() => expect(within(nameCell.closest("tr")!).getByText("Cancelled")).toBeInTheDocument());
    expect(screen.queryByPlaceholderText(/Reason/i)).not.toBeInTheDocument();

    const res = await mockAdapter.getVisit(visitRes.data.visit.id);
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.status).toBe("cancelled");
  });

  it("surfaces a CHARGES_LOCKED error inline, never via alert()", async () => {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "Charges Locked Patient",
      phone: "0311-9700003",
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
    const finalizeRes = await mockAdapter.finalizeCharges(visitId, 0);
    if (!finalizeRes.ok) throw new Error(`finalize failed: ${finalizeRes.message}`);

    const alertSpy = vi.spyOn(window, "alert");

    render(<TodayVisitsList />);
    const nameCell = await screen.findByText("Charges Locked Patient", { exact: false });
    const row = within(nameCell.closest("tr")!);
    fireEvent.click(row.getByRole("button", { name: "Cancel" }));
    fireEvent.change(row.getByPlaceholderText(/Reason/i), { target: { value: "Testing lock" } });
    fireEvent.click(row.getByRole("button", { name: "Confirm cancel" }));

    await waitFor(() => expect(row.getByText(/already been finalized/i)).toBeInTheDocument());
    expect(alertSpy).not.toHaveBeenCalled();

    const res = await mockAdapter.getVisit(visitId);
    if (!res.ok) throw new Error("expected ok");
    expect(res.data.status).toBe("prescribed");
  });

  it("is structurally unreachable for a doctor — getTodayVisits (which this screen is built on) forbids the doctor role", async () => {
    // TodayVisitsList is only ever rendered from the reception portal page
    // (confirmed: no doctor-portal route imports it, and DoctorQueue/
    // ConsultationForm have no cancel button at all) — this asserts the
    // underlying data call itself refuses a doctor caller, which is what
    // structurally guarantees a doctor can never reach this Cancel UI.
    await signIn("doctor1", "doctor123");
    const res = await mockAdapter.getTodayVisits();
    expect(res.ok).toBe(false);
  });
});
