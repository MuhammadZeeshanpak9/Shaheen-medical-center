// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { data } from "@/lib/data";

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/login");
  vi.restoreAllMocks();
});

// Addendum 30: the portal layout/PortalShell redirect here with a neutral
// ?reason=session param whenever there's no usable user (expired session OR
// a missing/inactive profile) — this page must show a visible, friendly
// message for that param, read without useSearchParams() (which would force
// a <Suspense> boundary and risk a production build failure) via a plain
// mount-effect read of window.location.search instead.
describe("LoginPage — ?reason=session shows a neutral session-ended message (Addendum 30)", () => {
  it("shows the message when ?reason=session is present", async () => {
    window.history.replaceState({}, "", "/login?reason=session");
    const LoginPage = (await import("@/app/login/page")).default;
    render(<LoginPage />);
    expect(await screen.findByText(/Your session has ended or your account is not active/i)).toBeInTheDocument();
  });

  it("shows no message when there is no reason param", async () => {
    window.history.replaceState({}, "", "/login");
    const LoginPage = (await import("@/app/login/page")).default;
    render(<LoginPage />);
    expect(screen.queryByText(/Your session has ended or your account is not active/i)).not.toBeInTheDocument();
  });
});

// Addendum 31: a successful sign-in must do a hard navigation
// (window.location.assign), not a client-side router.push — this
// guarantees the freshly set Supabase cookies are sent to the server-side
// portal layout guard on the very next request, with no stale router
// cache. This is the one flow that can't be verified against the live
// project directly, so it's covered here instead.
describe("LoginPage — a successful sign-in hard-navigates to the role home (Addendum 31)", () => {
  it("calls window.location.assign with the signed-in user's role home", async () => {
    vi.spyOn(data, "signIn").mockResolvedValue({
      ok: true,
      data: { id: "u1", username: "reception", role: "receptionist", fullName: "Reception", isActive: true, createdAt: new Date().toISOString() },
    });
    const assignSpy = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign: assignSpy });

    const LoginPage = (await import("@/app/login/page")).default;
    render(<LoginPage />);
    fireEvent.change(screen.getByLabelText(/username/i), { target: { value: "reception" } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: "reception123" } });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await vi.waitFor(() => expect(assignSpy).toHaveBeenCalledWith("/portal/reception"));
  });
});
