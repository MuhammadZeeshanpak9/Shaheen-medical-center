import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { MOCK_SESSION_COOKIE_NAME } from "@/lib/data/mock/session";
import { createServerSupabaseClient } from "@/lib/supabase/server";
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
 */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  if (process.env.NEXT_PUBLIC_DATA_MODE === "supabase") {
    const supabase = await createServerSupabaseClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) redirect("/login?reason=session");
  } else {
    const cookieStore = await cookies();
    const hasSession = Boolean(cookieStore.get(MOCK_SESSION_COOKIE_NAME)?.value);
    if (!hasSession) redirect("/login");
  }

  return <PortalShell>{children}</PortalShell>;
}
