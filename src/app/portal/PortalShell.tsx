"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useCurrentUser } from "@/lib/data/hooks";
import TopBar from "@/components/portal/TopBar";
import DemoModeBanner from "@/components/portal/DemoModeBanner";
import DevTestPanel from "@/components/portal/DevTestPanel";

export default function PortalShell({ children }: { children: React.ReactNode }) {
  const { data: user, loading } = useCurrentUser();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center text-navy/60">Loading…</div>;
  }

  if (!user) return null; // redirecting

  return (
    <div className="flex min-h-screen flex-col bg-sky/20">
      <DemoModeBanner />
      <TopBar user={user} />
      <main className="flex-1 px-6 py-6">{children}</main>
      <DevTestPanel currentUser={user} />
    </div>
  );
}
