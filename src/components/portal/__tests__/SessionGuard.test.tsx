// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";

vi.mock("@/lib/data", () => ({ DATA_MODE: "supabase" }));

type AuthChangeCallback = (event: string, session: { user: { id: string } } | null) => void;
let authChangeCallback: AuthChangeCallback = () => {};
let currentAuthUserId: string | null = "user-a";
let currentProfileRole = "receptionist";
let getUserError: unknown = null;
let getSessionUserId: string | null = null;
let getSessionError: unknown = null;
let refreshSessionUserId: string | null = null;
let refreshSessionError: unknown = null;
const unsubscribe = vi.fn();
const getUserMock = vi.fn(async () => ({
  data: { user: currentAuthUserId ? { id: currentAuthUserId } : null },
  error: getUserError,
}));
const getSessionMock = vi.fn(async () => ({
  data: { session: getSessionUserId ? { user: { id: getSessionUserId } } : null },
  error: getSessionError,
}));
const refreshSessionMock = vi.fn(async () => ({
  data: { session: refreshSessionUserId ? { user: { id: refreshSessionUserId } } : null },
  error: refreshSessionError,
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      onAuthStateChange: (cb: AuthChangeCallback) => {
        authChangeCallback = cb;
        return { data: { subscription: { unsubscribe } } };
      },
      getUser: getUserMock,
      getSession: getSessionMock,
      refreshSession: refreshSessionMock,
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
  getUserError = null;
  getSessionUserId = null;
  getSessionError = null;
  refreshSessionUserId = null;
  refreshSessionError = null;
  unsubscribe.mockClear();
  getUserMock.mockClear();
  getSessionMock.mockClear();
  refreshSessionMock.mockClear();
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
});

async function loadSessionGuard() {
  const mod = await import("@/components/portal/SessionGuard");
  return mod.default;
}

function fireVisible() {
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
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

  it("locks the screen with a sign-out message when the user signs out and the confirmation step also finds no session (Addendum 32)", async () => {
    const SessionGuard = await loadSessionGuard();
    // confirmSignedOutThenLock's getSession()/refreshSession() confirmation
    // step must also find no session for the lock to actually happen.
    getSessionUserId = null;
    refreshSessionUserId = null;
    render(
      <SessionGuard userId="user-a">
        <div>Portal content</div>
      </SessionGuard>,
    );

    authChangeCallback("SIGNED_OUT", null);

    await waitFor(() => expect(screen.getByText(/you were signed out/i)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /go to login/i })).toBeInTheDocument();
  });

  it("does NOT lock when getUser resolves with a TRANSIENT (retryable) error — retries instead (Addendum 32)", async () => {
    vi.useFakeTimers();
    try {
      const SessionGuard = await loadSessionGuard();
      currentAuthUserId = null;
      getUserError = new AuthRetryableFetchError("network blip", 0);
      render(
        <SessionGuard userId="user-a">
          <div>Portal content</div>
        </SessionGuard>,
      );

      fireVisible();
      // getUserMock resolves on a microtask, not a timer — flush it without
      // advancing fake timers.
      await Promise.resolve();
      await Promise.resolve();
      expect(getUserMock).toHaveBeenCalledTimes(1);

      expect(screen.getByText("Portal content")).toBeInTheDocument();
      expect(screen.queryByText(/you were signed out/i)).not.toBeInTheDocument();

      // The scheduled retry fires later — still no lock, since the error is
      // still transient and nothing else has resolved it in this test.
      await vi.advanceTimersByTimeAsync(5000);
      expect(screen.queryByText(/you were signed out/i)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("locks 'signed_out' when getUser resolves with a CONFIRMED no-session error (AuthSessionMissingError) and the confirmation step also finds no session (Addendum 32)", async () => {
    const SessionGuard = await loadSessionGuard();
    currentAuthUserId = null;
    getUserError = new AuthSessionMissingError();
    getSessionUserId = null;
    refreshSessionUserId = null;
    render(
      <SessionGuard userId="user-a">
        <div>Portal content</div>
      </SessionGuard>,
    );

    fireVisible();

    await waitFor(() => expect(screen.getByText(/you were signed out/i)).toBeInTheDocument());
  });

  it("does NOT lock on a SIGNED_OUT event when the confirmation step still finds a valid (refreshed) session — the self-heal case (Addendum 32)", async () => {
    const SessionGuard = await loadSessionGuard();
    getSessionUserId = null;
    refreshSessionUserId = "user-a";
    render(
      <SessionGuard userId="user-a">
        <div>Portal content</div>
      </SessionGuard>,
    );

    authChangeCallback("SIGNED_OUT", null);

    await waitFor(() => expect(screen.getByText("Portal content")).toBeInTheDocument());
    expect(screen.queryByText(/you were signed out/i)).not.toBeInTheDocument();
  });

  it("for a CONFIRMED server-side getUser error, skips getSession() entirely and goes straight to refreshSession() (Addendum 33, item 5)", async () => {
    const SessionGuard = await loadSessionGuard();
    currentAuthUserId = null;
    getUserError = new AuthSessionMissingError();
    refreshSessionUserId = "user-a"; // refresh succeeds and still matches the initial user
    render(
      <SessionGuard userId="user-a">
        <div>Portal content</div>
      </SessionGuard>,
    );

    fireVisible();

    await waitFor(() => expect(refreshSessionMock).toHaveBeenCalled());
    expect(getSessionMock).not.toHaveBeenCalled();
    expect(screen.getByText("Portal content")).toBeInTheDocument();
  });

  it("shows a non-secret diagnostic line on the lock overlay naming the reason, trigger, error class, and status (Addendum 33)", async () => {
    const SessionGuard = await loadSessionGuard();
    currentAuthUserId = null;
    getUserError = new AuthSessionMissingError();
    getSessionUserId = null;
    refreshSessionUserId = null;
    render(
      <SessionGuard userId="user-a">
        <div>Portal content</div>
      </SessionGuard>,
    );

    fireVisible();

    await waitFor(() => expect(screen.getByText(/you were signed out/i)).toBeInTheDocument());
    const diagnostic = screen.getByText(/Code: signed_out/);
    expect(diagnostic.textContent).toContain("trigger=getUser_error");
    expect(diagnostic.textContent).toContain("name=AuthSessionMissingError");
    expect(diagnostic.textContent).toContain("status=400");
    expect(diagnostic.textContent).not.toMatch(/user-a|token|cookie|@/i);
  });
});
