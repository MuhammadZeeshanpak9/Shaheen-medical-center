import "server-only";
import { NextResponse } from "next/server";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { requireAdminCaller, writeAdminAuditLog } from "../../../_auth";

export async function POST(request: Request, { params }: { params: Promise<{ userId: string }> }) {
  const caller = await requireAdminCaller();
  if (!caller.ok) return NextResponse.json(caller.body, { status: caller.status });

  const { userId } = await params;
  const { newPassword } = (await request.json()) as { newPassword: string };
  if (!newPassword || newPassword.length < 10) {
    return NextResponse.json({ ok: false, code: "VALIDATION_ERROR", message: "Password must be at least 10 characters.", details: { field: "newPassword" } }, { status: 400 });
  }

  const admin = createAdminSupabaseClient();

  const { data: profile } = await admin.from("profiles").select("username").eq("id", userId).single();
  if (profile && newPassword.toLowerCase() === profile.username.toLowerCase()) {
    return NextResponse.json({ ok: false, code: "VALIDATION_ERROR", message: "Password must not be the same as the username.", details: { field: "newPassword" } }, { status: 400 });
  }

  const { error } = await admin.auth.admin.updateUserById(userId, { password: newPassword });
  if (error) return NextResponse.json({ ok: false, code: "UNKNOWN_ERROR", message: error.message }, { status: 400 });

  await writeAdminAuditLog(caller.callerId, "user_password_reset", userId);
  return NextResponse.json({ ok: true });
}
