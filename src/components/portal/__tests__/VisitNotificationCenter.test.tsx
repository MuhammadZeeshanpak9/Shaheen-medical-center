// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import VisitNotificationCenter from "@/components/portal/VisitNotificationCenter";
import type { UserProfile } from "@/lib/data/contract";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

async function signIn(username: string, password: string): Promise<UserProfile> {
  const res = await mockAdapter.signIn(username, password);
  if (!res.ok) throw new Error(`signIn failed: ${res.message}`);
  const me = await mockAdapter.getCurrentUser();
  if (!me.ok || !me.data) throw new Error("expected current user");
  return me.data;
}

beforeEach(() => {
  resetDemoData();
  document.cookie = "smc_mock_session=; path=/; max-age=0";
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("VisitNotificationCenter (Addendum 23, Stage 3.5)", () => {
  it("does not notify for charges-pending visits that already existed on mount", async () => {
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({
      fullName: "Preexisting Pending Patient",
      phone: "0311-9600001",
      doctorId: "u-doctor1",
      consultationFee: 500,
    });
    if (!visitRes.ok) throw new Error("expected ok");
    await signIn("doctor1", "doctor123");
    await mockAdapter.startConsultation(visitRes.data.visit.id);
    await mockAdapter.finishVisit(visitRes.data.visit.id, {
      symptomIds: [],
      diagnosisIds: [],
      testIds: [],
      medicines: [],
    });

    const reception = await signIn("reception", "reception123");
    render(<VisitNotificationCenter user={reception} />);

    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("Preexisting Pending Patient")).not.toBeInTheDocument();
  });

  it("notifies reception when a new charges-pending visit arrives after mount", async () => {
    const reception = await signIn("reception", "reception123");

    // Fake timers must be installed before mount (see ChargesEditor's 10s-poll
    // test for why) — the mock realtime channel is cross-tab only (BroadcastChannel
    // never self-delivers), so the 10s poll fallback is this test's only route
    // to observe a mutation made from the same test context.
    vi.useFakeTimers();
    try {
      render(<VisitNotificationCenter user={reception} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      await signIn("reception", "reception123");
      const visitRes = await mockAdapter.registerPatientAndVisit({
        fullName: "Freshly Finished Patient",
        phone: "0311-9600002",
        doctorId: "u-doctor1",
        consultationFee: 500,
      });
      if (!visitRes.ok) throw new Error("expected ok");
      await signIn("doctor1", "doctor123");
      await mockAdapter.startConsultation(visitRes.data.visit.id);
      await mockAdapter.finishVisit(visitRes.data.visit.id, {
        symptomIds: [],
        diagnosisIds: [],
        testIds: [],
        medicines: [],
      });
      await signIn("reception", "reception123");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      expect(screen.getByText("Freshly Finished Patient")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never logs the patient's name or phone to the console", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const reception = await signIn("reception", "reception123");

    vi.useFakeTimers();
    try {
      render(<VisitNotificationCenter user={reception} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      const visitRes = await mockAdapter.registerPatientAndVisit({
        fullName: "Silent Patient Name",
        phone: "0311-9600003",
        doctorId: "u-doctor1",
        consultationFee: 500,
      });
      if (!visitRes.ok) throw new Error("expected ok");
      await signIn("doctor1", "doctor123");
      await mockAdapter.startConsultation(visitRes.data.visit.id);
      await mockAdapter.finishVisit(visitRes.data.visit.id, {
        symptomIds: [],
        diagnosisIds: [],
        testIds: [],
        medicines: [],
      });
      await signIn("reception", "reception123");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      expect(screen.getByText("Silent Patient Name")).toBeInTheDocument();

      const allLoggedText = [...logSpy.mock.calls, ...errorSpy.mock.calls].flat().join(" ");
      expect(allLoggedText).not.toContain("Silent Patient Name");
      expect(allLoggedText).not.toContain("0311-9600003");
    } finally {
      vi.useRealTimers();
    }
  });
});
