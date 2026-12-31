// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Addendum 30: PortalLayout only ever checks for a session's existence (mock
// cookie, or a real Supabase user) — it never queries profiles itself, so a
// mocked `createServerSupabaseClient` returning/not-returning a user is all
// that's needed to exercise both branches.
let mockGetUser: () => Promise<{ data: { user: { id: string } | null } }>;
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: async () => ({
    auth: { getUser: () => mockGetUser() },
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
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("PortalLayout — supabase mode (Addendum 30)", () => {
  it("renders PortalShell (no redirect) for a signed-in Supabase user", async () => {
    vi.stubEnv("NEXT_PUBLIC_DATA_MODE", "supabase");
    mockGetUser = async () => ({ data: { user: { id: "u-1" } } });
    const PortalLayout = (await import("@/app/portal/layout")).default;
    const result = await PortalLayout({ children: "content" as unknown as React.ReactNode });
    expect(result).toBeTruthy();
  });

  it("redirects to /login?reason=session when there is no Supabase session — the supabase-mode login smoke test: a signed-in user must NEVER be redirected", async () => {
    vi.stubEnv("NEXT_PUBLIC_DATA_MODE", "supabase");
    mockGetUser = async () => ({ data: { user: null } });
    const PortalLayout = (await import("@/app/portal/layout")).default;
    await expect(PortalLayout({ children: "content" as unknown as React.ReactNode })).rejects.toSatisfy((e: unknown) => redirectTargetOf(e) === "/login?reason=session");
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
