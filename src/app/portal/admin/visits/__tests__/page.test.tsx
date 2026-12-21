// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import AdminVisitsPage from "@/app/portal/admin/visits/page";

async function signIn(username: string, password: string) {
  const res = await mockAdapter.signIn(username, password);
  if (!res.ok) throw new Error(`signIn failed: ${res.message}`);
  return res.data;
}

async function makeFinalizedUndispensedVisit(phone: string) {
  await signIn("reception", "reception123");
  const visitRes = await mockAdapter.registerPatientAndVisit({
    fullName: "Stuck Visit Patient",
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
  const finalizeRes = await mockAdapter.finalizeCharges(visitId, 0);
  if (!finalizeRes.ok) throw new Error(`finalize failed: ${finalizeRes.message}`);

  return visitId;
}

beforeEach(() => {
  resetDemoData();
  document.cookie = "smc_mock_session=; path=/; max-age=0";
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("AdminVisitsPage (Amendment G8 — report-only 'Stuck' marker)", () => {
  it("shows a dark-red 'Stuck' badge for a prescribed+finalized+undispensed visit over a day old", async () => {
    await makeFinalizedUndispensedVisit("03001112222");

    vi.setSystemTime(new Date(Date.now() + 48 * 60 * 60 * 1000));
    await signIn("admin", "admin123");
    render(<AdminVisitsPage />);

    const row = (await screen.findByText("Stuck Visit Patient", { exact: false })).closest("tr");
    expect(row).not.toBeNull();
    expect(row && Array.from(row.querySelectorAll("*")).some((el) => el.textContent === "Stuck")).toBe(true);
  });

  it("does not show the badge for the same visit before the 1-day threshold", async () => {
    await makeFinalizedUndispensedVisit("03003334444");

    await signIn("admin", "admin123");
    render(<AdminVisitsPage />);

    const row = (await screen.findByText("Stuck Visit Patient", { exact: false })).closest("tr");
    expect(row).not.toBeNull();
    expect(row && Array.from(row.querySelectorAll("*")).some((el) => el.textContent === "Stuck")).toBe(false);
  });
});
