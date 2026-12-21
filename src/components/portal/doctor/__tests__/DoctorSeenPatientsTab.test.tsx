// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import DoctorSeenPatientsTab from "@/components/portal/doctor/DoctorSeenPatientsTab";

async function signIn(username: string, password: string) {
  const res = await mockAdapter.signIn(username, password);
  if (!res.ok) throw new Error(`signIn failed: ${res.message}`);
  return res.data;
}

async function makeFinishedVisit(fullName: string, phone: string, doctorUsername: string, doctorPassword: string, doctorId: string) {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName,
    phone,
    doctorId,
    consultationFee: 500,
  });
  if (!visitRes.ok) throw new Error("expected ok");
  await signIn(doctorUsername, doctorPassword);
  await mockAdapter.startConsultation(visitRes.data.visit.id);
  await mockAdapter.finishVisit(visitRes.data.visit.id, {
    symptomIds: [],
    diagnosisIds: [],
    testIds: [],
    medicines: [],
  });
  return visitRes.data.visit.id;
}

beforeEach(() => {
  resetDemoData();
  document.cookie = "smc_mock_session=; path=/; max-age=0";
});

afterEach(() => {
  cleanup();
});

describe("DoctorSeenPatientsTab (Addendum 23, Phase 2, Stage 4)", () => {
  it("renders the seen-patients list for the signed-in doctor", async () => {
    await makeFinishedVisit("Seen Tab Patient One", "0314-5550001", "doctor1", "doctor123", "u-doctor1");
    await signIn("doctor1", "doctor123");

    render(<DoctorSeenPatientsTab />);
    expect(await screen.findByText("Seen Tab Patient One", { exact: false })).toBeInTheDocument();
  });

  it("search filters by name, code, or phone", async () => {
    await makeFinishedVisit("Alpha Searchable Patient", "0314-5550002", "doctor1", "doctor123", "u-doctor1");
    await makeFinishedVisit("Beta Other Patient", "0314-5550003", "doctor1", "doctor123", "u-doctor1");
    await signIn("doctor1", "doctor123");

    render(<DoctorSeenPatientsTab />);
    await screen.findByText("Alpha Searchable Patient", { exact: false });
    expect(screen.getByText("Beta Other Patient", { exact: false })).toBeInTheDocument();

    const searchInput = screen.getByPlaceholderText("Search by name, code, or phone");
    fireEvent.change(searchInput, { target: { value: "Alpha" } });

    expect(screen.getByText("Alpha Searchable Patient", { exact: false })).toBeInTheDocument();
    expect(screen.queryByText("Beta Other Patient", { exact: false })).not.toBeInTheDocument();
  });

  it("does not list a patient this doctor never saw", async () => {
    await makeFinishedVisit("Other Doctor Patient", "0314-5550004", "doctor2", "doctor123", "u-doctor2");
    await signIn("doctor1", "doctor123");

    render(<DoctorSeenPatientsTab />);
    // doctor1 has pre-seeded demo patients, so the list is non-empty — assert
    // the specific other-doctor-only patient never appears, not emptiness.
    await screen.findByPlaceholderText("Search by name, code, or phone");
    expect(screen.queryByText("Other Doctor Patient", { exact: false })).not.toBeInTheDocument();
  });

  it("opening a patient shows their visit history and no money/price text", async () => {
    await makeFinishedVisit("History Reveal Patient", "0314-5550005", "doctor1", "doctor123", "u-doctor1");
    await signIn("doctor1", "doctor123");

    render(<DoctorSeenPatientsTab />);
    const searchInput = await screen.findByPlaceholderText("Search by name, code, or phone");
    fireEvent.change(searchInput, { target: { value: "History Reveal" } });

    const nameText = await screen.findByText("History Reveal Patient", { exact: false });
    const row = nameText.closest("button")!.parentElement!;
    const toggleButton = within(row).getByRole("button", { name: /History Reveal Patient/i });
    fireEvent.click(toggleButton);

    const showHistoryButton = await screen.findByRole("button", { name: /Show full patient history/i });
    fireEvent.click(showHistoryButton);

    await screen.findByText(/Dr\. /i);
    const panelText = document.body.textContent ?? "";
    expect(panelText).not.toMatch(/Rs\s?\d/);
    expect(panelText.toLowerCase()).not.toContain("price");
    expect(panelText.toLowerCase()).not.toContain("fee");
  });
});
