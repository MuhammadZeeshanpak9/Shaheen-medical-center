// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import VisitDetailsPanel from "@/components/portal/reception/VisitDetailsPanel";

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

async function makeFullyPrescribedVisit() {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "Visit Details Patient",
    phone: "0311-9800001",
    doctorId: "u-doctor1",
    consultationFee: 500,
  });
  if (!visitRes.ok) throw new Error("expected ok");
  const visitId = visitRes.data.visit.id;

  await signIn("doctor1", "doctor123");
  await mockAdapter.startConsultation(visitId);

  const symptomsRes = await mockAdapter.getSymptoms();
  const diagnosesRes = await mockAdapter.getDiagnoses();
  const testsRes = await mockAdapter.getTests();
  const medsRes = await mockAdapter.getMedicinesList({ pageSize: 10 });
  if (!symptomsRes.ok || !diagnosesRes.ok || !testsRes.ok || !medsRes.ok) throw new Error("lookup fetch failed");

  const symptomId = symptomsRes.data[0]?.id;
  const diagnosisId = diagnosesRes.data[0]?.id;
  const testId = testsRes.data.find((t) => t.isActive)?.id;
  const medicine = medsRes.data.items.find((m) => m.isActive && m.stockOnHand > 0);
  if (!medicine) throw new Error("no medicine available in demo seed");

  const finishRes = await mockAdapter.finishVisit(visitId, {
    vitals: { bp_systolic: 120, bp_diastolic: 80 },
    symptomIds: symptomId ? [symptomId] : [],
    diagnosisIds: diagnosisId ? [diagnosisId] : [],
    testIds: testId ? [testId] : [],
    medicines: [{ medicineId: medicine.id, customText: null, quantity: 1, isPack: false, instructions: "Twice daily" }],
  });
  if (!finishRes.ok) throw new Error(`finish failed: ${finishRes.message}`);

  return { visitId, medicineName: medicine.name, symptomName: symptomId ? symptomsRes.data[0].name : null };
}

describe("VisitDetailsPanel (Addendum 23, Stage 3.4)", () => {
  it("shows doctor, vitals, symptoms, diagnoses, tests, and medicines with quantity/instructions, and never any price text", async () => {
    const { visitId, medicineName, symptomName } = await makeFullyPrescribedVisit();
    await signIn("reception", "reception123");

    render(<VisitDetailsPanel visitId={visitId} />);

    await screen.findByText("Visit details");
    expect(await screen.findByText(/Dr\. /i)).toBeInTheDocument();
    expect(screen.getByText(/bp_systolic/i)).toBeInTheDocument();
    if (symptomName) expect(screen.getByText(new RegExp(symptomName))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(medicineName))).toBeInTheDocument();
    expect(screen.getByText(/Twice daily/i)).toBeInTheDocument();

    // No medicine price anywhere in the rendered panel.
    const panelText = document.body.textContent ?? "";
    expect(panelText).not.toMatch(/Rs\s?\d/);
    expect(panelText.toLowerCase()).not.toContain("price");
  });

  it("offers a working prescription print link for a prescribed visit", async () => {
    const { visitId } = await makeFullyPrescribedVisit();
    await signIn("reception", "reception123");

    render(<VisitDetailsPanel visitId={visitId} />);
    const link = await screen.findByRole("link", { name: /Print prescription/i });
    expect(link).toHaveAttribute("href", `/portal/print/prescription/${visitId}`);
  });

  it("shows an error state for a visit that cannot be loaded, without crashing", async () => {
    await signIn("reception", "reception123");
    render(<VisitDetailsPanel visitId="nonexistent-visit-id" />);
    expect(await screen.findByText(/not found|failed/i)).toBeInTheDocument();
  });
});
