"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { DATA_MODE } from "@/lib/data";
import { roleHome } from "@/lib/role-home";
import { isTransientAuthError } from "@/lib/supabase/auth-error";
import { recordSessionDiagnostic, type LockTrigger } from "@/lib/supabase/session-diagnostics";

/**
 * Addendum 23, Amendment G4: Supabase auth sessions are shared across every
 * tab of the same browser. A user observed a Reception tab silently become
 * an Admin session because a DIFFERENT tab signed in as someone else — a real
 * safety problem in a clinic, since actions could then be taken under the
 * wrong identity without anyone noticing. This guard remembers which user id
 * this tab first rendered with and locks the whole screen the moment that
 * changes, rather than letting the tab silently keep rendering (and polling/
 * mutating data) under a different identity.
 *
 * Mounted once in PortalShell, so it covers every role's portal pages. In
 * mock mode there is no real Supabase session to desync across tabs (the
 * mock adapter's session lives in a cookie, not supabase-js), so this is a
 * no-op there — it only ever locks in NEXT_PUBLIC_DATA_MODE=supabase.
 *
 * While locked, the overlay REPLACES `children` entirely (rather than just
 * rendering on top) — every polling interval and realtime subscription in
 * this tree lives inside a useEffect that tears itself down on unmount, so
 * unmounting is what actually "stops all data fetching/polling/realtime in
 * the locked tab", with no need to thread a global pause flag through
 * useContractQuery or every realtime subscription.
 *
 * Addendum 32: getUser() with no session resolves with user: null AND an
 * AuthSessionMissingError — a TRANSIENT failure (network/5xx) also
 * resolves with user: null, but with a different, retryable error. This
 * guard used to treat both identically and lock on the very first
 * transient blip. A TRANSIENT error now retries instead of locking; a
 * CONFIRMED no-session response goes through one more getSession()/
 * refreshSession() check (cheap, gives a borderline sleeping-tab wake-up
 * race one chance to self-heal) before actually locking as "signed_out".
 */
export default function SessionGuard({ userId, children }: { userId: string; children: React.ReactNode }) {
  const [lockReason, setLockReason] = useState<"changed" | "signed_out" | null>(null);
  const [lockDiagnostic, setLockDiagnostic] = useState<string | null>(null);
  const initialUserIdRef = useRef(userId);

  useEffect(() => {
    if (DATA_MODE !== "supabase") return;
    const supabase = createClient();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    function lockIfStillUnlocked(reason: "changed" | "signed_out", trigger: LockTrigger, error?: unknown) {
      const text = recordSessionDiagnostic(reason, trigger, error);
      setLockReason((prev) => prev ?? reason);
      setLockDiagnostic((prev) => prev ?? text);
    }

    function checkAgainstUser(currentUserId: string | null, trigger: LockTrigger) {
      if (currentUserId !== initialUserIdRef.current) {
        lockIfStillUnlocked("changed", trigger);
      }
    }

    // Addendum 33: when the trigger is a CONFIRMED server-side error from
    // getUser() (not a plain SIGNED_OUT event), a local getSession() read
    // is not accepted as proof of a live session — it only reads
    // local/cached state and can't tell "truly signed out" apart from
    // "this tab's cached session just hasn't synced yet". Go straight to
    // refreshSession(), which actually asks the server.
    async function confirmSignedOutThenLock(trigger: LockTrigger, triggerError?: unknown) {
      try {
        if (trigger !== "signed_out_event") {
          const refreshRes = await supabase.auth.refreshSession();
          if (refreshRes.error && isTransientAuthError(refreshRes.error)) return retrySoon();
          if (refreshRes.data.session?.user.id) return checkAgainstUser(refreshRes.data.session.user.id, trigger);
          return lockIfStillUnlocked("signed_out", trigger, refreshRes.error ?? triggerError);
        }
        // A plain SIGNED_OUT event: a cheap local getSession() read first
        // gives a borderline case (e.g. a stale event firing just as
        // another code path already restored the session) a chance to
        // self-heal before the costlier refreshSession() round trip.
        const sessionRes = await supabase.auth.getSession();
        if (sessionRes.error && isTransientAuthError(sessionRes.error)) return retrySoon();
        if (sessionRes.data.session?.user.id) return checkAgainstUser(sessionRes.data.session.user.id, trigger);
        const refreshRes = await supabase.auth.refreshSession();
        if (refreshRes.error && isTransientAuthError(refreshRes.error)) return retrySoon();
        if (refreshRes.data.session?.user.id) return checkAgainstUser(refreshRes.data.session.user.id, trigger);
      } catch {
        return retrySoon();
      }
      lockIfStillUnlocked("signed_out", trigger, triggerError);
    }

    function retrySoon() {
      if (retryTimer) return;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        recheckOnVisible();
      }, 5000);
    }

    function handleAuthResult(error: unknown, userIdOrNull: string | null) {
      if (error) {
        if (isTransientAuthError(error)) {
          retrySoon();
          return;
        }
        void confirmSignedOutThenLock("getUser_error", error);
        return;
      }
      if (userIdOrNull === null) {
        void confirmSignedOutThenLock("getUser_error");
        return;
      }
      checkAgainstUser(userIdOrNull, "getUser_error");
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        void confirmSignedOutThenLock("signed_out_event");
        return;
      }
      checkAgainstUser(session?.user.id ?? null, "signed_out_event");
    });

    function recheckOnVisible() {
      if (document.visibilityState !== "visible") return;
      supabase.auth
        .getUser()
        .then(({ data, error }) => handleAuthResult(error, data.user?.id ?? null))
        .catch(() => retrySoon());
    }
    document.addEventListener("visibilitychange", recheckOnVisible);
    window.addEventListener("online", recheckOnVisible);

    return () => {
      subscription.unsubscribe();
      document.removeEventListener("visibilitychange", recheckOnVisible);
      window.removeEventListener("online", recheckOnVisible);
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, []);

  if (!lockReason) return <>{children}</>;

  async function handleReload() {
    if (lockReason === "signed_out") {
      window.location.href = "/login";
      return;
    }
    // Resolve the NEW session's own role so we land on ITS home, not the
    // tab's original role's home — a hard navigation (not router.replace),
    // since this must start a fully fresh app load under the new identity.
    const supabase = createClient();
    const { data: userRes } = await supabase.auth.getUser();
    if (!userRes.user) {
      window.location.href = "/login";
      return;
    }
    const { data: profile } = await supabase.from("profiles").select("role").eq("id", userRes.user.id).maybeSingle();
    const role = (profile?.role as keyof typeof roleHome | undefined) ?? undefined;
    window.location.href = role ? roleHome[role] : "/login";
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/90 p-6">
      <div className="max-w-sm rounded-md bg-white p-6 text-center shadow-lg">
        <h2 className="mb-2 font-display text-lg font-semibold text-navy">
          {lockReason === "signed_out" ? "You were signed out" : "Your session changed in another tab"}
        </h2>
        <p className="mb-4 text-sm text-navy/70">
          {lockReason === "signed_out"
            ? "This tab is now locked. Please sign in again."
            : "Another tab signed in as a different user. This tab is now locked to keep actions from being taken under the wrong identity."}
        </p>
        <button onClick={handleReload} className="rounded-md bg-blue px-4 py-2 text-sm font-medium text-white hover:bg-blue/90">
          {lockReason === "signed_out" ? "Go to login" : "Reload this tab"}
        </button>
        {lockDiagnostic && <p className="mt-3 text-xs text-navy/40">{lockDiagnostic}</p>}
      </div>
    </div>
  );
}
