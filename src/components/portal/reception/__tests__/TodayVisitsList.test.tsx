// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
