import "server-only";
import { NextResponse } from "next/server";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { requireAdminCaller, writeAdminAuditLog } from "../../../_auth";

export async function POST(request: Request, { params }: { params: Promise<{ userId: string }> }) {
  const caller = await requireAdminCaller();
  if (!caller.ok) return NextResponse.json(caller.body, { status: caller.status });

  const { userId } = await params;
  const { newPassword } = (await request.json()) as { newPassword: string };
  if (!newPassword || newPassword.length < 8) {
    return NextResponse.json({ ok: false, code: "VALIDATION_ERROR", message: "Password must be at least 8 characters.", details: { field: "newPassword" } }, { status: 400 });
  }

  const admin = createAdminSupabaseClient();
  const { error } = await admin.auth.admin.updateUserById(userId, { password: newPassword });
  if (error) return NextResponse.json({ ok: false, code: "UNKNOWN_ERROR", message: error.message }, { status: 400 });

  await writeAdminAuditLog(caller.callerId, "user_password_reset", userId);
  return NextResponse.json({ ok: true });
}
