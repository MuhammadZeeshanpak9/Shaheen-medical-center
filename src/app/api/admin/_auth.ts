import "server-only";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

/**
 * Shared guard for every /api/admin/users* route: resolves the caller from
 * the RLS-respecting session cookie (never trust a client-sent role) and
 * confirms they are an active admin before any service-role operation runs.
 */
export async function requireAdminCaller(): Promise<
  { ok: true; callerId: string } | { ok: false; status: number; body: { code: string; message: string } }
> {
  const supabase = await createServerSupabaseClient();
  const { data: userRes } = await supabase.auth.getUser();
  if (!userRes.user) {
    return { ok: false, status: 401, body: { code: "UNAUTHENTICATED", message: "Not signed in." } };
  }
  const { data: profile } = await supabase.from("profiles").select("role, is_active").eq("id", userRes.user.id).maybeSingle();
  if (!profile || !profile.is_active || profile.role !== "admin") {
    return { ok: false, status: 403, body: { code: "FORBIDDEN", message: "Admin access required." } };
  }
  return { ok: true, callerId: userRes.user.id };
}

export async function writeAdminAuditLog(actorId: string, action: string, entityId: string, details?: unknown) {
  const admin = createAdminSupabaseClient();
  await admin.from("audit_log").insert({
    actor_id: actorId,
    action,
    entity_type: "user",
    entity_id: entityId,
    details: details ?? null,
  });
}
