// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

let currentPathname = "/portal/reception";
const replaceMock = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => currentPathname,
  useRouter: () => ({ replace: replaceMock }),
}));

let mockUser: { id: string; fullName: string; role: string } | null = {
  id: "u-reception1",
  fullName: "Rina Receptionist",
  role: "receptionist",
};
let mockError: string | null = null;
const refetchMock = vi.fn();
vi.mock("@/lib/data/hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/data/hooks")>();
  return {
    ...actual,
    useCurrentUser: () => ({ data: mockUser, loading: false, error: mockError, refreshError: null, refetch: refetchMock }),
  };
});

afterEach(() => {
  cleanup();
  currentPathname = "/portal/reception";
  mockUser = { id: "u-reception1", fullName: "Rina Receptionist", role: "receptionist" };
  mockError = null;
  replaceMock.mockClear();
  refetchMock.mockClear();
  window.sessionStorage.clear();
});

describe("PortalShell — print-route bypass (Addendum 24)", () => {
  it("renders the full shell chrome for a normal portal route", async () => {
    currentPathname = "/portal/reception";
    const PortalShell = (await import("@/app/portal/PortalShell")).default;
    render(<PortalShell>{<p>page content</p>}</PortalShell>);

    expect(screen.getByText(/Shaheen Medical Center — Staff Portal/i)).toBeInTheDocument();
    expect(screen.getByText("page content")).toBeInTheDocument();
  });

  it("renders only the children (no TopBar chrome) for a /portal/print/ route", async () => {
    currentPathname = "/portal/print/receipt/visit-1";
    const PortalShell = (await import("@/app/portal/PortalShell")).default;
    render(<PortalShell>{<p>receipt content</p>}</PortalShell>);

    expect(screen.queryByText(/Shaheen Medical Center — Staff Portal/i)).not.toBeInTheDocument();
    expect(screen.getByText("receipt content")).toBeInTheDocument();
  });
});

// Addendum 30: a valid Supabase session with no/inactive profile reaches
// PortalShell with user === null (getCurrentUser returns ok(null) for that
// case) — must redirect to the same neutral ?reason=session param the
// server-side portal layout guard uses for an expired session, never land
// silently with no explanation.
describe("PortalShell — no user redirects with a neutral ?reason=session param (Addendum 30)", () => {
  it("redirects to /login?reason=session when useCurrentUser has no user and no error (confirmed signed out)", async () => {
    mockUser = null;
    mockError = null;
    const PortalShell = (await import("@/app/portal/PortalShell")).default;
    render(<PortalShell>{<p>page content</p>}</PortalShell>);

    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/login?reason=session"));
    expect(screen.queryByText("page content")).not.toBeInTheDocument();
  });
});

// Addendum 32: getCurrentUser now returns an error Result (instead of
// ok(null)) for a TRANSIENT failure (network/5xx) — PortalShell must never
// treat that the same as a confirmed sign-out.
describe("PortalShell — a lookup error must never be treated as signed out (Addendum 32)", () => {
  it("does NOT redirect when the first load itself returns an error (no prior user) — shows a retry state instead", async () => {
    mockUser = null;
    mockError = "Network error";
    const PortalShell = (await import("@/app/portal/PortalShell")).default;
    render(<PortalShell>{<p>page content</p>}</PortalShell>);

    await waitFor(() => expect(screen.getByText(/couldn.t verify your session/i)).toBeInTheDocument());
    expect(replaceMock).not.toHaveBeenCalled();
    expect(screen.queryByText("page content")).not.toBeInTheDocument();
  });

  it("keeps rendering the last-known user when a later refetch fails (user already loaded once)", async () => {
    mockUser = { id: "u-reception1", fullName: "Rina Receptionist", role: "receptionist" };
    mockError = "Network error";
    const PortalShell = (await import("@/app/portal/PortalShell")).default;
    render(<PortalShell>{<p>page content</p>}</PortalShell>);

    expect(screen.getByText("page content")).toBeInTheDocument();
    expect(replaceMock).not.toHaveBeenCalled();
  });
});

// Addendum 33: up to 3 retries with backoff (3s, 6s, 12s) before leaving
// the "Try again" button up permanently; "Retrying…" is shown only while
// an automatic retry is still pending.
describe("PortalShell — first-load failure retries up to 3 times with backoff (Addendum 33)", () => {
  it("retries automatically 3 times (3s, 6s, 12s) then stops auto-retrying, keeping 'Try again' available throughout", async () => {
    vi.useFakeTimers();
    try {
      mockUser = null;
      mockError = "Network error";
      const PortalShell = (await import("@/app/portal/PortalShell")).default;
      render(<PortalShell>{<p>page content</p>}</PortalShell>);

      expect(screen.getByText(/retrying/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(refetchMock).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(refetchMock).toHaveBeenCalledTimes(2);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(12000);
      });
      expect(refetchMock).toHaveBeenCalledTimes(3);

      // Budget exhausted — no 4th automatic retry, but the button stays.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30000);
      });
      expect(refetchMock).toHaveBeenCalledTimes(3);
      expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
