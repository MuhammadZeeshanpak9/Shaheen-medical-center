import "server-only";
import { NextResponse } from "next/server";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { requireAdminCaller, writeAdminAuditLog } from "../../../_auth";

export async function POST(request: Request, { params }: { params: Promise<{ userId: string }> }) {
  const caller = await requireAdminCaller();
  if (!caller.ok) return NextResponse.json(caller.body, { status: caller.status });

  const { userId } = await params;
  const { role } = (await request.json()) as { role: string };

  const admin = createAdminSupabaseClient();
  const { data: profile, error } = await admin.from("profiles").update({ role }).eq("id", userId).select("*").maybeSingle();
  if (error) return NextResponse.json({ ok: false, code: "UNKNOWN_ERROR", message: error.message }, { status: 400 });
  if (!profile) return NextResponse.json({ ok: false, code: "NOT_FOUND", message: "User not found." }, { status: 404 });

  await writeAdminAuditLog(caller.callerId, "user_role_changed", userId, { role });

  return NextResponse.json({
    id: profile.id,
    username: profile.username,
    fullName: profile.full_name,
    role: profile.role,
    designation: profile.designation ?? undefined,
    isActive: profile.is_active,
    createdAt: profile.created_at,
  });
}
