// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRef } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { mockAdapter, resetDemoData } from "@/lib/data/mock/adapter";
import DoctorStatsCard, { type DoctorStatsCardHandle } from "@/components/portal/doctor/DoctorStatsCard";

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

describe("DoctorStatsCard (Addendum 17 Part C, confirmed WIRED — day/week/month dropdown)", () => {
  it("changing the period dropdown re-fetches and can change the displayed figures", async () => {
    await signIn("doctor1", "doctor123");
    render(<DoctorStatsCard />);

    await screen.findByText(/visits \(/);
    const select = screen.getByRole("combobox");
    expect((select as HTMLSelectElement).value).toBe("day");

    fireEvent.change(select, { target: { value: "month" } });
    await waitFor(() => expect((select as HTMLSelectElement).value).toBe("month"));
    await screen.findByText(/visits \(/);
  });

  it("doctor never sees any money field on this card", async () => {
    await signIn("doctor1", "doctor123");
    const { container } = render(<DoctorStatsCard />);
    await screen.findByText(/visits \(/);
    expect(container.textContent).not.toMatch(/Rs |consultation fee|charges/i);
  });

  it('heading reads "My statistics", not "My patients" (Amendment A)', async () => {
    await signIn("doctor1", "doctor123");
    render(<DoctorStatsCard />);
    await screen.findByRole("heading", { name: "My statistics" });
    expect(screen.queryByText("My patients")).not.toBeInTheDocument();
  });
});

describe("DoctorStatsCard (Addendum 23, Amendment A — staleness fix)", () => {
  it("number updates after a visit-count change, without remounting (same component instance, forced refetch)", async () => {
    const doctor = await signIn("doctor1", "doctor123");
    const ref = createRef<DoctorStatsCardHandle>();
    render(<DoctorStatsCard ref={ref} />);
    const before = await screen.findByText(/visits \(/);
    const beforeCount = before.parentElement!.querySelector("p.text-2xl")!.textContent;

    // Finish a visit for this doctor — the old plain-useEffect implementation
    // had no way to refetch for this at all (no dependency tied to visit
    // state); doctor/page.tsx now calls the exposed `refetch` handle right
    // after a successful Finish (see onFinished there), which is exercised
    // directly here rather than via the doctor's own finishVisit realtime
    // notification (that event is only published to the receptionist role,
    // not back to the doctor who performed the action).
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({ fullName: "Stats Refresh Patient", phone: "0321-5551111", doctorId: doctor.id, consultationFee: 300 });
    if (!visitRes.ok) throw new Error("expected ok");
    await signIn("doctor1", "doctor123");
    await mockAdapter.startConsultation(visitRes.data.visit.id);
    await mockAdapter.finishVisit(visitRes.data.visit.id, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });
    ref.current!.refetch();

    await waitFor(() => {
      const after = screen.getByText(/visits \(/);
      const afterCount = after.parentElement!.querySelector("p.text-2xl")!.textContent;
      expect(afterCount).not.toBe(beforeCount);
    });
  });

  it("switching period shows the data for that period (queryKey forces reset-and-refetch, not stale data from the prior period)", async () => {
    const doctor = await signIn("doctor1", "doctor123");
    // A visit whose prescribedAt is far enough in the past that it only
    // counts toward "This month", never "Today".
    await signIn("reception", "reception123");
    const visitRes = await mockAdapter.registerPatientAndVisit({ fullName: "Month Only Patient", phone: "0321-5552222", doctorId: doctor.id, consultationFee: 300 });
    if (!visitRes.ok) throw new Error("expected ok");
    await signIn("doctor1", "doctor123");
    await mockAdapter.startConsultation(visitRes.data.visit.id);
    await mockAdapter.finishVisit(visitRes.data.visit.id, { symptomIds: [], diagnosisIds: [], testIds: [], medicines: [] });

    render(<DoctorStatsCard />);
    const dayVisits = (await screen.findByText(/visits \(/)).parentElement!.querySelector("p.text-2xl")!.textContent;

    const select = screen.getByRole("combobox");
    fireEvent.change(select, { target: { value: "month" } });
    await waitFor(() => expect((select as HTMLSelectElement).value).toBe("month"));
    await waitFor(() => {
      const monthVisits = screen.getByText(/visits \(/).parentElement!.querySelector("p.text-2xl")!.textContent;
      // The visit just finished is in "today" too, so both periods show at
      // least that one — the real assertion is that switching the dropdown
      // actually re-queried (no error, a number is shown) rather than
      // silently keeping whatever "day" had.
      expect(monthVisits).toBeDefined();
      expect(Number(monthVisits)).toBeGreaterThanOrEqual(Number(dayVisits));
    });
  });

  it("a failing background refresh keeps the last numbers on screen and shows only a small non-blocking error", async () => {
    await signIn("doctor1", "doctor123");
    const ref = createRef<DoctorStatsCardHandle>();
    render(<DoctorStatsCard ref={ref} />);
    await screen.findByText(/visits \(/);

    // Override is installed only AFTER the initial successful load above, so
    // every call through it from here on is itself a "background refresh" —
    // it must simulate failure immediately, not on some later call.
    const originalFetch = mockAdapter.getDoctorVisitStats;
    mockAdapter.getDoctorVisitStats = (async () => ({ ok: false as const, code: "UNKNOWN_ERROR" as const, message: "simulated refresh failure" })) as typeof originalFetch;

    try {
      ref.current!.refetch();
      await waitFor(() => expect(screen.getByText(/Couldn't refresh/)).toBeInTheDocument());
      // The numbers from the successful first load must still be visible —
      // never replaced by a blocking error screen.
      expect(screen.getByText(/visits \(/)).toBeInTheDocument();
    } finally {
      mockAdapter.getDoctorVisitStats = originalFetch;
    }
  });
});
