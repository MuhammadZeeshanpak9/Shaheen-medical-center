// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
