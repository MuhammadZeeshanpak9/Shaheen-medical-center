// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";

// Addendum 30: PortalLayout only ever checks for a session's existence (mock
// cookie, or a real Supabase user) — it never queries profiles itself, so a
// mocked `createServerSupabaseClient` returning/not-returning a user is all
// that's needed to exercise both branches.
let mockGetUserImpl: () => Promise<{ data: { user: { id: string } | null }; error?: unknown }>;
const mockGetUser = vi.fn(() => mockGetUserImpl());
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: async () => ({
    auth: { getUser: mockGetUser },
  }),
}));

let mockCookieValue: string | undefined;
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (_name: string) => (mockCookieValue !== undefined ? { value: mockCookieValue } : undefined),
  }),
}));

vi.mock("@/app/portal/PortalShell", () => ({
  default: ({ children }: { children: unknown }) => children,
}));

function redirectTargetOf(error: unknown): string {
  const digest = error && typeof error === "object" && "digest" in error ? String((error as { digest: unknown }).digest) : "";
  // NEXT_REDIRECT;<type>;<url>;<statusCode>;
  const parts = digest.split(";");
  return parts[2] ?? "";
}

beforeEach(() => {
  vi.resetModules();
  mockCookieValue = undefined;
  mockGetUser.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("PortalLayout — supabase mode (Addendum 30)", () => {
  it("renders PortalShell (no redirect) for a signed-in Supabase user", async () => {
    vi.stubEnv("NEXT_PUBLIC_DATA_MODE", "supabase");
    mockGetUserImpl = async () => ({ data: { user: { id: "u-1" } } });
    const PortalLayout = (await import("@/app/portal/layout")).default;
    const result = await PortalLayout({ children: "content" as unknown as React.ReactNode });
    expect(result).toBeTruthy();
  });

  it("redirects to /login?reason=session when there is no Supabase session — the supabase-mode login smoke test: a signed-in user must NEVER be redirected", async () => {
    vi.stubEnv("NEXT_PUBLIC_DATA_MODE", "supabase");
    mockGetUserImpl = async () => ({ data: { user: null } });
    const PortalLayout = (await import("@/app/portal/layout")).default;
    await expect(PortalLayout({ children: "content" as unknown as React.ReactNode })).rejects.toSatisfy((e: unknown) => redirectTargetOf(e) === "/login?reason=session");
  });
});

// Addendum 32: a TRANSIENT getUser() failure (network/5xx) here used to
// redirect a perfectly valid session straight to /login, just as readily
// as a real sign-out — this hits every brand-new tab (print tabs are
// opened via window.open constantly in this app) with no prior success to
// fall back on. A TRANSIENT error now gets exactly one retry; a CONFIRMED
// no-session response (AuthSessionMissingError) redirects immediately.
describe("PortalLayout — supabase mode, TRANSIENT vs CONFIRMED getUser() failures (Addendum 32)", () => {
  it("retries once on a TRANSIENT error, then renders when the retry succeeds", async () => {
    vi.stubEnv("NEXT_PUBLIC_DATA_MODE", "supabase");
    let call = 0;
    mockGetUserImpl = async () => {
      call += 1;
      if (call === 1) return { data: { user: null }, error: new AuthRetryableFetchError("network blip", 0) };
      return { data: { user: { id: "u-1" } } };
    };
    const PortalLayout = (await import("@/app/portal/layout")).default;
    const result = await PortalLayout({ children: "content" as unknown as React.ReactNode });
    expect(result).toBeTruthy();
    expect(mockGetUser).toHaveBeenCalledTimes(2);
  });

  it("redirects after the retry also fails with a TRANSIENT error", async () => {
    vi.stubEnv("NEXT_PUBLIC_DATA_MODE", "supabase");
    mockGetUserImpl = async () => ({ data: { user: null }, error: new AuthRetryableFetchError("network blip", 0) });
    const PortalLayout = (await import("@/app/portal/layout")).default;
    await expect(PortalLayout({ children: "content" as unknown as React.ReactNode })).rejects.toSatisfy((e: unknown) => redirectTargetOf(e) === "/login?reason=session");
    expect(mockGetUser).toHaveBeenCalledTimes(2);
  });

  it("redirects IMMEDIATELY on a CONFIRMED no-session error (AuthSessionMissingError) — no retry attempted", async () => {
    vi.stubEnv("NEXT_PUBLIC_DATA_MODE", "supabase");
    mockGetUserImpl = async () => ({ data: { user: null }, error: new AuthSessionMissingError() });
    const PortalLayout = (await import("@/app/portal/layout")).default;
    await expect(PortalLayout({ children: "content" as unknown as React.ReactNode })).rejects.toSatisfy((e: unknown) => redirectTargetOf(e) === "/login?reason=session");
    expect(mockGetUser).toHaveBeenCalledTimes(1);
  });
});

describe("PortalLayout — mock mode (Addendum 30, unchanged behavior)", () => {
  it("renders PortalShell when the mock session cookie is present", async () => {
    vi.stubEnv("NEXT_PUBLIC_DATA_MODE", "mock");
    mockCookieValue = "u-1";
    const PortalLayout = (await import("@/app/portal/layout")).default;
    const result = await PortalLayout({ children: "content" as unknown as React.ReactNode });
    expect(result).toBeTruthy();
  });

  it("redirects to /login when the mock session cookie is absent", async () => {
    vi.stubEnv("NEXT_PUBLIC_DATA_MODE", "mock");
    mockCookieValue = undefined;
    const PortalLayout = (await import("@/app/portal/layout")).default;
    await expect(PortalLayout({ children: "content" as unknown as React.ReactNode })).rejects.toSatisfy((e: unknown) => redirectTargetOf(e) === "/login");
  });
});
