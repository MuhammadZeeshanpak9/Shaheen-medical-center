import "server-only";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";

/**
 * Service-role client — bypasses RLS entirely. Never imported client-side
 * ("server-only" throws a build error if it is). Used only by the admin
 * user-management server actions (create/deactivate/reactivate/reset-password/
 * change-role), since those operate on auth.users via the Admin API, which
 * RLS-respecting clients cannot do.
 */
export function createAdminSupabaseClient() {
  return createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/** Synthetic email domain for staff accounts — no real inbox, email_confirm: true, no emails sent. */
export const STAFF_EMAIL_DOMAIN = "staff.shaheen.local";
