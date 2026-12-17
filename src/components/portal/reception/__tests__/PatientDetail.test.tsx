// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import PatientDetail from "@/components/portal/reception/PatientDetail";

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

describe("PatientDetail (Addendum 21, item b — reception pending-balance badge)", () => {
  it("shows the pending charges balance as a badge once a receivable exists", async () => {
    await signIn("reception", "reception123");
    const search = await mockAdapter.searchPatients("SMC-000001");
    if (!search.ok) throw new Error("expected ok");
    const patient = search.data.items[0];

    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "Badge Test Patient",
      phone: "0311-9000001",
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
    const chargesRes = await mockAdapter.finalizeCharges(visitId, 200);
    if (!chargesRes.ok) throw new Error(`finalize failed: ${chargesRes.message}`);

    render(<PatientDetail patient={{ ...patient, id: visitRes.data.patient.id, fullName: visitRes.data.patient.fullName }} />);

    await waitFor(() => expect(screen.getByText(/Pending Rs 300/)).toBeInTheDocument());
  });

  it("shows no badge when there is no pending balance", async () => {
    await signIn("reception", "reception123");
    const search = await mockAdapter.searchPatients("SMC-000001");
    if (!search.ok) throw new Error("expected ok");
    const patient = search.data.items[0];

    render(<PatientDetail patient={patient} />);

    await waitFor(() => expect(screen.getByText(patient.fullName)).toBeInTheDocument());
    expect(screen.queryByText(/Pending Rs/)).not.toBeInTheDocument();
  });

  it("only reads charges+medicine scopes, never the walkin scope, for a patientId identity", async () => {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "Scope Test Patient",
      phone: "0311-9000002",
      doctorId: "u-doctor1",
      consultationFee: 500,
    });
    if (!visitRes.ok) throw new Error("expected ok");
    const visitId = visitRes.data.visit.id;

    await signIn("doctor1", "doctor123");
    await mockAdapter.startConsultation(visitId);
    await mockAdapter.finishVisit(visitId, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });

    await signIn("reception", "reception123");
    await mockAdapter.finalizeCharges(visitId, 0);

    const balanceRes = await mockAdapter.getBalance({ patientId: visitRes.data.patient.id });
    if (!balanceRes.ok) throw new Error("expected ok");
    expect(balanceRes.data.every((row) => row.scope !== "walkin")).toBe(true);
  });
});
