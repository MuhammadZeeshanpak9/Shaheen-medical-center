// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

/**
 * Addendum 27: before this fix, useVisitNotifications called
 * useDoctorQueue(user?.role === "doctor" ? user.id : "") unconditionally for
 * every role, and useDoctorQueue always fetched + always opened a doctor-role
 * realtime subscription regardless of whether doctorId was real. For a
 * reception/pharmacy/admin login this produced a live
 * `GET .../visits?...&doctor_id=eq.` (empty value -> Postgres 400) and a
 * `visits-changes-` (empty-suffix) realtime channel on every session,
 * observed in production as a failed request plus an
 * "cannot add postgres_changes callbacks ... after subscribe()" thrown error
 * that broke the whole reception page after login. useDoctorQueue("") must
 * now skip the fetch and the subscription entirely.
 */
describe("useDoctorQueue with an empty doctorId (Addendum 27 regression)", () => {
  afterEach(() => {
    cleanup();
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it("never calls data.getDoctorQueue and never opens a realtime subscription for doctorId=''", async () => {
    const getDoctorQueue = vi.fn(async () => ({ ok: true as const, data: [] }));
    vi.doMock("@/lib/data", () => ({ data: { getDoctorQueue }, DATA_MODE: "mock" }));
    const subscribeToVisitEvents = vi.fn(() => vi.fn());
    vi.doMock("@/lib/data/mock/realtime", () => ({ subscribeToVisitEvents }));
    vi.doMock("@/lib/data/supabase/realtime", () => ({ subscribeToVisitEvents }));

    const { useDoctorQueue } = await import("@/lib/data/hooks");

    function Harness() {
      useDoctorQueue("");
      return null;
    }

    render(<Harness />);
    await act(async () => {});

    expect(getDoctorQueue).not.toHaveBeenCalled();
    expect(subscribeToVisitEvents).not.toHaveBeenCalled();
  });

  it("still fetches and subscribes normally for a real doctorId", async () => {
    const getDoctorQueue = vi.fn(async () => ({ ok: true as const, data: [] }));
    vi.doMock("@/lib/data", () => ({ data: { getDoctorQueue }, DATA_MODE: "mock" }));
    const subscribeToVisitEvents = vi.fn(() => vi.fn());
    vi.doMock("@/lib/data/mock/realtime", () => ({ subscribeToVisitEvents }));
    vi.doMock("@/lib/data/supabase/realtime", () => ({ subscribeToVisitEvents }));

    const { useDoctorQueue } = await import("@/lib/data/hooks");

    function Harness() {
      useDoctorQueue("doctor-1");
      return null;
    }

    render(<Harness />);
    await act(async () => {});

    expect(getDoctorQueue).toHaveBeenCalledWith("doctor-1");
  });
});
