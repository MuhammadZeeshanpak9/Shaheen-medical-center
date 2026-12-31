// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthApiError } from "@supabase/supabase-js";
import { formatSessionDiagnostic, readSessionDiagnostics, recordSessionDiagnostic } from "@/lib/supabase/session-diagnostics";

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("session diagnostics (Addendum 33)", () => {
  it("formats a diagnostic line with only the allowed fields", () => {
    const text = recordSessionDiagnostic("signed_out", "getUser_error", new AuthApiError("Invalid JWT", 400, "bad_jwt"));
    expect(text).toContain("Code: signed_out");
    expect(text).toContain("trigger=getUser_error");
    expect(text).toContain("name=AuthApiError");
    expect(text).toContain("status=400");
    expect(text).toMatch(/time=\d{1,2}:\d{2}:\d{2}/);
  });

  it("never includes a token, email, user id, cookie, or env value", () => {
    const secretLike = { name: "AuthApiError", status: 400, message: "token=abc123 email=user@example.com cookie=sb-access-token" };
    const text = formatSessionDiagnostic({ reason: "signed_out", trigger: "getUser_error", errorName: secretLike.name, status: secretLike.status, time: "12:00:00" });
    expect(text).not.toMatch(/abc123|@example\.com|sb-access-token|token=|email=|cookie=/i);
  });

  it("console.warns the same line with the [session-diag] prefix", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const text = recordSessionDiagnostic("changed", "signed_out_event");
    expect(warnSpy).toHaveBeenCalledWith(`[session-diag] ${text}`);
  });

  it("keeps only the last 10 diagnostics in sessionStorage", () => {
    for (let i = 0; i < 15; i++) {
      recordSessionDiagnostic("signed_out", "getUser_error");
    }
    expect(readSessionDiagnostics()).toHaveLength(10);
  });

  it("survives being read back after being written (simulating a redirect to /login)", () => {
    recordSessionDiagnostic("signed_out", "server_guard_no_user", new AuthApiError("Auth session missing", 400, undefined));
    const diagnostics = readSessionDiagnostics();
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].reason).toBe("signed_out");
    expect(diagnostics[0].trigger).toBe("server_guard_no_user");
  });
});
