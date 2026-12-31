/**
 * Addendum 33: a non-secret diagnostic trail for why a tab locked/redirected
 * to /login, so a report of "it signed me out" can be matched against what
 * actually happened without ever needing to read .env.local, a token, a
 * cookie, or any user-identifying value.
 *
 * Allowed fields only: the lock reason, the trigger, the error class name,
 * the numeric HTTP status, and a local timestamp. Never a token, email,
 * user id, cookie, or env value — callers must not pass any of those in.
 */

export type LockReason = "changed" | "signed_out";
export type LockTrigger = "signed_out_event" | "getUser_error" | "refresh_failed" | "server_guard_no_user" | "portal_shell_no_user";

export interface SessionDiagnostic {
  reason: LockReason;
  trigger: LockTrigger;
  errorName?: string;
  status?: number;
  time: string;
}

const STORAGE_KEY = "smc_session_diagnostics";
const MAX_ENTRIES = 10;

function errorNameAndStatus(error: unknown): { errorName?: string; status?: number } {
  if (!error || typeof error !== "object") return {};
  const name = "name" in error ? String((error as { name: unknown }).name) : undefined;
  const status = "status" in error && typeof (error as { status: unknown }).status === "number" ? (error as { status: number }).status : undefined;
  return { errorName: name, status };
}

export function buildSessionDiagnostic(reason: LockReason, trigger: LockTrigger, error?: unknown): SessionDiagnostic {
  const { errorName, status } = errorNameAndStatus(error);
  return {
    reason,
    trigger,
    errorName,
    status,
    time: new Date().toLocaleTimeString(),
  };
}

export function formatSessionDiagnostic(d: SessionDiagnostic): string {
  const parts = [`Code: ${d.reason}`, `trigger=${d.trigger}`];
  if (d.errorName) parts.push(`name=${d.errorName}`);
  if (d.status !== undefined) parts.push(`status=${d.status}`);
  parts.push(`time=${d.time}`);
  return parts.join(" | ");
}

/** Records a diagnostic (console.warn + sessionStorage, capped at the last MAX_ENTRIES) and returns its formatted text. */
export function recordSessionDiagnostic(reason: LockReason, trigger: LockTrigger, error?: unknown): string {
  const diagnostic = buildSessionDiagnostic(reason, trigger, error);
  const text = formatSessionDiagnostic(diagnostic);
  console.warn(`[session-diag] ${text}`);
  try {
    const existing = readSessionDiagnostics();
    const next = [...existing, diagnostic].slice(-MAX_ENTRIES);
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // sessionStorage unavailable (e.g. private browsing quota) — the
    // console.warn above is the only durability guarantee in that case.
  }
  return text;
}

export function readSessionDiagnostics(): SessionDiagnostic[] {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
