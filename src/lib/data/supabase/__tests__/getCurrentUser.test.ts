import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";

/**
 * Addendum 32: getCurrentUser() must never collapse a TRANSIENT getUser()
 * failure (network/5xx) into ok(null) — that used to be indistinguishable
 * from a real sign-out to every caller (PortalShell, layout.tsx). Only a
 * CONFIRMED no-session response (AuthSessionMissingError, or a clean
 * no-user/no-error response) may return ok(null).
 */
let getUserImpl: () => Promise<{ data: { user: { id: string } | null }; error?: unknown }>;
let profileRow: Record<string, unknown> | null = null;

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getUser: () => getUserImpl() },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: profileRow, error: null }),
        }),
      }),
    }),
  }),
}));

afterEach(() => {
  vi.resetModules();
  profileRow = null;
});

async function loadAdapter() {
  const mod = await import("@/lib/data/supabase/adapter");
  return mod.supabaseAdapter;
}

describe("supabaseAdapter.getCurrentUser (Addendum 32)", () => {
  it("returns an error Result (not ok(null)) when getUser() resolves with a TRANSIENT error", async () => {
    getUserImpl = async () => ({ data: { user: null }, error: new AuthRetryableFetchError("network blip", 0) });
    const adapter = await loadAdapter();
    const res = await adapter.getCurrentUser();
    expect(res.ok).toBe(false);
  });

  it("returns ok(null) when getUser() resolves with a CONFIRMED no-session error (AuthSessionMissingError)", async () => {
    getUserImpl = async () => ({ data: { user: null }, error: new AuthSessionMissingError() });
    const adapter = await loadAdapter();
    const res = await adapter.getCurrentUser();
    expect(res).toEqual({ ok: true, data: null });
  });

  it("returns ok(null) for a clean no-user response with no error", async () => {
    getUserImpl = async () => ({ data: { user: null } });
    const adapter = await loadAdapter();
    const res = await adapter.getCurrentUser();
    expect(res).toEqual({ ok: true, data: null });
  });

  it("returns the mapped profile for a signed-in, active user", async () => {
    getUserImpl = async () => ({ data: { user: { id: "u-1" } } });
    profileRow = {
      id: "u-1",
      username: "reception",
      full_name: "Rina Receptionist",
      role: "receptionist",
      designation: null,
      is_active: true,
      created_at: "2024-01-01T00:00:00Z",
    };
    const adapter = await loadAdapter();
    const res = await adapter.getCurrentUser();
    if (!res.ok) throw new Error("expected ok");
    expect(res.data?.username).toBe("reception");
  });
});
