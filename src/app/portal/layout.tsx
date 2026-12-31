import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { MOCK_SESSION_COOKIE_NAME } from "@/lib/data/mock/session";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { isTransientAuthError } from "@/lib/supabase/auth-error";
import PortalShell from "./PortalShell";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/**
 * Server-side route guard: only checks that a session exists at all — never
 * whether the profile behind it is active or has a role, which stays a
 * client-side check in PortalShell via useCurrentUser() (it needs the
 * profiles table, which this guard has no reason to query twice).
 *
 * Addendum 30: this guard was mock-cookie-only from the original mock-first
 * build and was never given a supabase-mode branch when real auth was added
 * — every real sign-in's session was accepted by Supabase but rejected here,
 * bouncing straight back to /login on every navigation into /portal/*.
 *
 * Addendum 32: this guard runs fresh on every full page load — including
 * every print tab, which this app opens via window.open(..., "_blank") a
 * lot — so a single TRANSIENT getUser() failure (network/5xx) here used to
 * redirect a perfectly valid session to /login just as readily as a real
 * sign-out. A TRANSIENT failure now gets exactly one retry before
 * redirecting; a CONFIRMED no-session response (including
 * AuthSessionMissingError) redirects immediately, with no retry, so a real
 * sign-out is never delayed.
 */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  if (process.env.NEXT_PUBLIC_DATA_MODE === "supabase") {
    const supabase = await createServerSupabaseClient();
    let result = await supabase.auth.getUser();
    if (result.error && isTransientAuthError(result.error)) {
      result = await supabase.auth.getUser();
    }
    if (!result.data.user) {
      // Addendum 33: a non-secret diagnostic trail (error class name +
      // numeric status only — never a token/cookie/user id) carried via
      // the redirect URL, since this guard runs server-side and has no
      // sessionStorage of its own. login/page.tsx records it into
      // sessionStorage on mount.
      const error = result.error as { name?: string; status?: number } | undefined;
      const params = new URLSearchParams({ reason: "session", trigger: "server_guard_no_user" });
      if (error?.name) params.set("errName", error.name);
      if (error?.status !== undefined) params.set("errStatus", String(error.status));
      redirect(`/login?${params.toString()}`);
    }
  } else {
    const cookieStore = await cookies();
    const hasSession = Boolean(cookieStore.get(MOCK_SESSION_COOKIE_NAME)?.value);
    if (!hasSession) redirect("/login");
  }

  return <PortalShell>{children}</PortalShell>;
}
