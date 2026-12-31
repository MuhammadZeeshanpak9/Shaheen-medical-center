"use client";

import { useEffect } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useCurrentUser } from "@/lib/data/hooks";
import TopBar from "@/components/portal/TopBar";
import DemoModeBanner from "@/components/portal/DemoModeBanner";
import DevTestPanel from "@/components/portal/DevTestPanel";
import SessionGuard from "@/components/portal/SessionGuard";
import VisitNotificationCenter from "@/components/portal/VisitNotificationCenter";

export default function PortalShell({ children }: { children: React.ReactNode }) {
  const { data: user, loading } = useCurrentUser();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    // Addendum 30: same neutral ?reason=session param the server-side
    // portal layout guard uses for an expired session — this branch covers
    // the other case that lands here with no user: a valid Supabase session
    // whose profile is missing or inactive (getCurrentUser returns ok(null)
    // rather than an error for that case).
    if (!loading && !user) router.replace("/login?reason=session");
  }, [loading, user, router]);

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center text-navy/60">Loading…</div>;
  }

  if (!user) return null; // redirecting

  // Addendum 24: print pages must never carry the shell's chrome — its
  // min-h-screen wrapper drives the printed page height on a thermal
  // printer (the real bug), and VisitNotificationCenter must never fire a
  // toast/beep while a receipt is open for printing.
  if (pathname?.startsWith("/portal/print/")) {
    return <SessionGuard userId={user.id}>{children}</SessionGuard>;
  }

  return (
    <SessionGuard userId={user.id}>
      <div className="flex min-h-screen flex-col bg-sky/20">
        <DemoModeBanner />
        <TopBar user={user} />
        <main className="flex-1 px-6 py-6">{children}</main>
        <DevTestPanel currentUser={user} />
        <VisitNotificationCenter user={user} />
      </div>
    </SessionGuard>
  );
}
