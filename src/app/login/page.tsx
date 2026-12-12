"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Logo from "@/components/ui/Logo";
import PortalButton from "@/components/portal/PortalButton";
import { data, DATA_MODE } from "@/lib/data";

const roleHome: Record<string, string> = {
  admin: "/portal/admin",
  receptionist: "/portal/reception",
  doctor: "/portal/doctor",
  pharmacy: "/portal/pharmacy",
};

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const router = useRouter();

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
    router.push(roleHome[result.data.role] ?? "/portal");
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

        {DATA_MODE === "mock" && (
          <div className="mt-6 rounded-md bg-sky/40 p-3 text-xs text-navy/70">
            <p className="mb-1 font-semibold">Demo credentials (mock mode only):</p>
            <ul className="space-y-0.5">
              <li>admin / admin123</li>
              <li>reception / reception123</li>
              <li>doctor1, doctor2 / doctor123</li>
              <li>pharmacy / pharmacy123</li>
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
