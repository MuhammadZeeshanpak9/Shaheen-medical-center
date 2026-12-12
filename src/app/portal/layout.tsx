import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { MOCK_SESSION_COOKIE_NAME } from "@/lib/data/mock/session";
import PortalShell from "./PortalShell";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/**
 * Server-side route guard: only checks that a session cookie is present.
 * The mock's in-memory store lives in the browser and is not reachable from
 * the server in mock mode (see architecture notes), so validating the
 * session against actual user data — and redirecting if the user was
 * deactivated or the cookie is stale — happens client-side in PortalShell
 * via useCurrentUser(). In Step 7 this same cookie-presence check becomes
 * a real Supabase session check in proxy.ts, with the same client-side
 * fallback validation.
 */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const hasSession = Boolean(cookieStore.get(MOCK_SESSION_COOKIE_NAME)?.value);
  if (!hasSession) redirect("/login");

  return <PortalShell>{children}</PortalShell>;
}
