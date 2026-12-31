"use client";

import { useEffect, useRef } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useCurrentUser } from "@/lib/data/hooks";
import TopBar from "@/components/portal/TopBar";
import DemoModeBanner from "@/components/portal/DemoModeBanner";
import DevTestPanel from "@/components/portal/DevTestPanel";
import SessionGuard from "@/components/portal/SessionGuard";
import VisitNotificationCenter from "@/components/portal/VisitNotificationCenter";

export default function PortalShell({ children }: { children: React.ReactNode }) {
  const { data: user, loading, error, refetch } = useCurrentUser();
  const router = useRouter();
  const pathname = usePathname();
  const retriedRef = useRef(false);

  useEffect(() => {
    // Addendum 30: same neutral ?reason=session param the server-side
    // portal layout guard uses for an expired session — this branch covers
    // the other case that lands here with no user: a valid Supabase session
    // whose profile is missing or inactive (getCurrentUser returns ok(null)
    // rather than an error for that case).
    //
    // Addendum 32: only redirect on a CONFIRMED no-user result (error is
    // unset) — getCurrentUser now returns an error Result instead of
    // ok(null) for a TRANSIENT failure (network/5xx), so error being set
    // here means the lookup itself failed, not that the user is signed
    // out. Never redirect on that; let the retry below recover instead.
    if (!loading && !user && !error) router.replace("/login?reason=session");
  }, [loading, user, error, router]);

  useEffect(() => {
    // One retry for a transient first-load failure — covers a brand-new
    // tab (e.g. a print tab) whose very first getCurrentUser() call hit a
    // passing network blip, with nothing yet successfully loaded to fall
    // back on.
    if (error && !user && !retriedRef.current) {
      retriedRef.current = true;
      const timer = setTimeout(refetch, 3000);
      return () => clearTimeout(timer);
    }
  }, [error, user, refetch]);

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center text-navy/60">Loading…</div>;
  }

  if (error && !user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 text-navy/60">
        <p>Couldn&apos;t verify your session. Retrying…</p>
        <button onClick={() => refetch()} className="rounded-md bg-blue px-4 py-2 text-sm font-medium text-white hover:bg-blue/90">
          Try again
        </button>
      </div>
    );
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
