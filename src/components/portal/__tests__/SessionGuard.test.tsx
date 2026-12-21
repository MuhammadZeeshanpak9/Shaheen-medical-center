// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("@/lib/data", () => ({ DATA_MODE: "supabase" }));

type AuthChangeCallback = (event: string, session: { user: { id: string } } | null) => void;
let authChangeCallback: AuthChangeCallback = () => {};
let currentAuthUserId: string | null = "user-a";
let currentProfileRole = "receptionist";
const unsubscribe = vi.fn();

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      onAuthStateChange: (cb: AuthChangeCallback) => {
        authChangeCallback = cb;
        return { data: { subscription: { unsubscribe } } };
      },
      getUser: async () => ({ data: { user: currentAuthUserId ? { id: currentAuthUserId } : null } }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { role: currentProfileRole } }),
        }),
      }),
    }),
  }),
}));

beforeEach(() => {
  currentAuthUserId = "user-a";
  currentProfileRole = "receptionist";
  unsubscribe.mockClear();
});

afterEach(() => {
  cleanup();
});

async function loadSessionGuard() {
  const mod = await import("@/components/portal/SessionGuard");
  return mod.default;
}

describe("SessionGuard (Addendum 23, Amendment G4 — cross-tab session-identity hazard)", () => {
  it("renders children with no overlay for the same user", async () => {
    const SessionGuard = await loadSessionGuard();
    render(
      <SessionGuard userId="user-a">
        <div>Portal content</div>
      </SessionGuard>,
    );
    expect(screen.getByText("Portal content")).toBeInTheDocument();
    expect(screen.queryByText(/session changed/i)).not.toBeInTheDocument();
  });

  it("locks the screen and unmounts children when a different user signs in on another tab", async () => {
    const SessionGuard = await loadSessionGuard();
    render(
      <SessionGuard userId="user-a">
        <div>Portal content</div>
      </SessionGuard>,
    );
    expect(screen.getByText("Portal content")).toBeInTheDocument();

    authChangeCallback("SIGNED_IN", { user: { id: "user-b" } });

    await waitFor(() => expect(screen.getByText(/your session changed in another tab/i)).toBeInTheDocument());
    // Children (and therefore their polling/realtime effects) are unmounted, not just covered.
    expect(screen.queryByText("Portal content")).not.toBeInTheDocument();
  });

  it("locks the screen with a sign-out message when the user signs out", async () => {
    const SessionGuard = await loadSessionGuard();
    render(
      <SessionGuard userId="user-a">
        <div>Portal content</div>
      </SessionGuard>,
    );

    authChangeCallback("SIGNED_OUT", null);

    await waitFor(() => expect(screen.getByText(/you were signed out/i)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /go to login/i })).toBeInTheDocument();
  });
});
