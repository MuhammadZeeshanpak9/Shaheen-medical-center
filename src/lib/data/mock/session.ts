/**
 * Mock session lives in a cookie (not only localStorage), so the server-side
 * route guard (/portal layout, and proxy.ts after the Step 7 swap) can read
 * it exactly the way it will read the real Supabase session cookie — a
 * cookie read, never a localStorage read a server component/proxy could
 * never see anyway.
 */

const COOKIE_NAME = "smc_mock_session";

export function setSessionCookie(userId: string): void {
  if (typeof document === "undefined") return;
  // Mock-only opaque token; the real adapter replaces this with a Supabase session cookie.
  document.cookie = `${COOKIE_NAME}=${encodeURIComponent(userId)}; path=/; max-age=${60 * 60 * 24 * 7}; SameSite=Lax`;
}

export function clearSessionCookie(): void {
  if (typeof document === "undefined") return;
  document.cookie = `${COOKIE_NAME}=; path=/; max-age=0; SameSite=Lax`;
}

export function readSessionCookieClient(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${COOKIE_NAME}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

/** For server-side reads (route guard), given a Cookie header-parsed value. */
export function readSessionCookieValue(cookieValue: string | undefined): string | null {
  return cookieValue ?? null;
}

export const MOCK_SESSION_COOKIE_NAME = COOKIE_NAME;
