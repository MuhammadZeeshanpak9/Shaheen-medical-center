// @vitest-environment node
import { describe, expect, it } from "vitest";
import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError } from "@supabase/supabase-js";
import { isTransientAuthError } from "@/lib/supabase/auth-error";

describe("isTransientAuthError (Addendum 32)", () => {
  it("classifies AuthRetryableFetchError as transient", () => {
    expect(isTransientAuthError(new AuthRetryableFetchError("network blip", 0))).toBe(true);
  });

  it("classifies AuthSessionMissingError as NOT transient (a confirmed sign-out)", () => {
    expect(isTransientAuthError(new AuthSessionMissingError())).toBe(false);
  });

  it("classifies a generic 4xx AuthApiError as NOT transient", () => {
    expect(isTransientAuthError(new AuthApiError("Invalid JWT", 400, "bad_jwt"))).toBe(false);
    expect(isTransientAuthError(new AuthApiError("Refresh token not found", 400, "refresh_token_not_found"))).toBe(false);
  });

  it("classifies a 5xx AuthApiError as transient", () => {
    expect(isTransientAuthError(new AuthApiError("Internal error", 500, "unexpected_failure"))).toBe(true);
  });

  it("classifies 408 (request timeout) and 429 (rate limited) as transient (Addendum 33)", () => {
    expect(isTransientAuthError(new AuthApiError("Request timeout", 408, "request_timeout"))).toBe(true);
    expect(isTransientAuthError(new AuthApiError("Too many requests", 429, "over_request_rate_limit"))).toBe(true);
  });

  it("classifies a plain thrown exception (not an AuthError) as transient", () => {
    expect(isTransientAuthError(new TypeError("fetch failed"))).toBe(true);
  });

  it("classifies no error as not transient (nothing to retry)", () => {
    expect(isTransientAuthError(null)).toBe(false);
    expect(isTransientAuthError(undefined)).toBe(false);
  });
});
