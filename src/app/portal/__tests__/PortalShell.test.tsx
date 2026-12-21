// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

let currentPathname = "/portal/reception";
vi.mock("next/navigation", () => ({
  usePathname: () => currentPathname,
  useRouter: () => ({ replace: vi.fn() }),
}));

vi.mock("@/lib/data/hooks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/data/hooks")>();
  return {
    ...actual,
    useCurrentUser: () => ({
      data: { id: "u-reception1", fullName: "Rina Receptionist", role: "receptionist" },
      loading: false,
    }),
  };
});

afterEach(() => {
  cleanup();
  currentPathname = "/portal/reception";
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
