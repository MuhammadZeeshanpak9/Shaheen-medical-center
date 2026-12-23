import "server-only";
import { NextResponse } from "next/server";
import { createAdminSupabaseClient, STAFF_EMAIL_DOMAIN } from "@/lib/supabase/admin";
import { requireAdminCaller, writeAdminAuditLog } from "../_auth";

/**
 * Staff accounts have no real email, so sign-in uses a synthetic
 * username@staff.shaheen.local address with email_confirm: true (no emails
 * ever sent) — see src/lib/supabase/admin.ts.
 */
export async function POST(request: Request) {
  const caller = await requireAdminCaller();
  if (!caller.ok) return NextResponse.json(caller.body, { status: caller.status });

  const input = (await request.json()) as { username: string; fullName: string; role: string; designation?: string; password: string };
  const username = input.username.trim().toLowerCase();
  if (!username) {
    return NextResponse.json({ ok: false, code: "VALIDATION_ERROR", message: "Username is required.", details: { field: "username" } }, { status: 400 });
  }
  if (!input.password || input.password.length < 10) {
    return NextResponse.json({ ok: false, code: "VALIDATION_ERROR", message: "Password must be at least 10 characters.", details: { field: "password" } }, { status: 400 });
  }
  if (input.password.toLowerCase() === username.toLowerCase()) {
    return NextResponse.json({ ok: false, code: "VALIDATION_ERROR", message: "Password must not be the same as the username.", details: { field: "password" } }, { status: 400 });
  }

  const admin = createAdminSupabaseClient();
  const email = `${username}@${STAFF_EMAIL_DOMAIN}`;

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password: input.password,
    email_confirm: true,
  });
  if (createError || !created.user) {
    const message = createError?.message ?? "Failed to create account.";
    const isDuplicate = /already.*registered|duplicate/i.test(message);
    return NextResponse.json(
      { ok: false, code: "VALIDATION_ERROR", message: isDuplicate ? "Username already taken." : message, details: { field: "username" } },
      { status: 400 },
    );
  }

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .insert({
      id: created.user.id,
      username,
      full_name: input.fullName.trim(),
      role: input.role,
      designation: input.designation ?? null,
      is_active: true,
    })
    .select("*")
    .single();

  if (profileError || !profile) {
    // Roll back the orphaned auth user so a failed profile insert never leaves a half-created account.
    await admin.auth.admin.deleteUser(created.user.id);
    return NextResponse.json({ ok: false, code: "VALIDATION_ERROR", message: profileError?.message ?? "Failed to create profile." }, { status: 400 });
  }

  await writeAdminAuditLog(caller.callerId, "user_created", profile.id, { username, role: input.role });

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
