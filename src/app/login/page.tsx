"use client";

import { useEffect, useState } from "react";
import Logo from "@/components/ui/Logo";
import PortalButton from "@/components/portal/PortalButton";
import { data } from "@/lib/data";

const roleHome: Record<string, string> = {
  admin: "/portal/admin",
  receptionist: "/portal/reception",
  doctor: "/portal/doctor",
  pharmacy: "/portal/pharmacy",
};

// Addendum 30: a neutral message true in every case where the portal layout
// or PortalShell found no usable user — an expired session (server-side
// guard) or a valid session with a missing/inactive profile (client-side).
// Deliberately read without useSearchParams() (which would require wrapping
// this page in <Suspense> or risk npm run build failing during prerender
// analysis) — a plain mount-effect read of window.location.search avoids
// that entirely, since it only ever runs client-side.
const SESSION_ENDED_MESSAGE = "Your session has ended or your account is not active. Please sign in again, or contact the administrator.";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("reason") === "session") setError(SESSION_ENDED_MESSAGE);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const result = await data.signIn(username, password);
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    // Addendum 31: a hard navigation (not router.push) guarantees the
    // freshly set Supabase cookies are sent on the next request to the
    // server-side portal layout guard, and avoids any stale client router
    // cache — this is the one flow that can't be verified against the live
    // project directly, so this errs toward the safer navigation.
    window.location.assign(roleHome[result.data.role] ?? "/portal");
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-sky/30 px-4">
      <div className="w-full max-w-sm rounded-lg border border-line bg-white p-8 shadow-sm">
        <div className="mb-6 flex flex-col items-center gap-3">
          <Logo className="h-14 w-14" />
          <h1 className="font-display text-lg font-semibold text-navy">Staff Login</h1>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1 text-sm text-navy">
            Username
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="rounded-md border border-line px-3 py-2 text-sm"
              autoComplete="username"
              required
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-navy">
            Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="rounded-md border border-line px-3 py-2 text-sm"
              autoComplete="current-password"
              required
            />
          </label>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <PortalButton type="submit" disabled={submitting} className="mt-2">
            {submitting ? "Signing in…" : "Sign in"}
          </PortalButton>
        </form>
      </div>
    </div>
  );
}
