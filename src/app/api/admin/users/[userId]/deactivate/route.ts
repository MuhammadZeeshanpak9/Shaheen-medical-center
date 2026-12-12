import "server-only";
import { NextResponse } from "next/server";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { requireAdminCaller, writeAdminAuditLog } from "../../../_auth";

export async function POST(_request: Request, { params }: { params: Promise<{ userId: string }> }) {
  const caller = await requireAdminCaller();
  if (!caller.ok) return NextResponse.json(caller.body, { status: caller.status });

  const { userId } = await params;
  const admin = createAdminSupabaseClient();
  const { error } = await admin.from("profiles").update({ is_active: false }).eq("id", userId);
  if (error) return NextResponse.json({ ok: false, code: "UNKNOWN_ERROR", message: error.message }, { status: 400 });

  await writeAdminAuditLog(caller.callerId, "user_deactivated", userId);
  return NextResponse.json({ ok: true });
}
