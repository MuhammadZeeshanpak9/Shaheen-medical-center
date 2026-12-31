import { isAuthError, isAuthRetryableFetchError, isAuthSessionMissingError } from "@supabase/supabase-js";

/**
 * Addendum 32: supabase.auth.getUser()/getSession() with NO session does
 * NOT resolve with "no error" — it resolves with user: null and an
 * AuthSessionMissingError (status 400). Treating ANY error the same as a
 * confirmed sign-out (as this codebase did before this addendum) locks a
 * tab out, or redirects it to /login, on a plain network blip. This
 * classifies an auth error as TRANSIENT (retry, never sign out) or a
 * CONFIRMED auth failure (treat as signed out) so every call site applies
 * the same rule.
 */
export function isTransientAuthError(error: unknown): boolean {
  if (!error) return false;
  if (isAuthRetryableFetchError(error)) return true;
  if (isAuthSessionMissingError(error)) return false;
  if (isAuthError(error)) {
    const status = (error as { status?: number }).status;
    // Addendum 33: 408 (request timeout) and 429 (rate limited) are also
    // transient — worth one retry, never a sign-out.
    if (status === 0 || status === 408 || status === 429 || (status !== undefined && status >= 500)) return true;
    return false;
  }
  // Not an AuthError at all — a thrown network exception or similar.
  return true;
}
