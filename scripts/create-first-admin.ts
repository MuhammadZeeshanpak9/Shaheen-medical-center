/**
 * Creates the first admin account on a fresh project — every subsequent
 * staff account is created through the Admin > Users UI (which routes
 * through /api/admin/users, requiring an existing admin session), so this
 * script is the only way to bootstrap the very first one.
 *
 * Usage: SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/create-first-admin.ts <username> <full-name> <password>
 */
import { createClient } from "@supabase/supabase-js";
import ws from "ws";

const STAFF_EMAIL_DOMAIN = "staff.shaheen.local";

async function main() {
  const [usernameArg, fullName, password] = process.argv.slice(2);
  if (!usernameArg || !fullName || !password) {
    console.error("Usage: npx tsx scripts/create-first-admin.ts <username> <full-name> <password>");
    process.exit(1);
  }
  if (password.length < 8) {
    console.error("create-first-admin: password must be at least 8 characters.");
    process.exit(1);
  }

  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("create-first-admin: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.");
    process.exit(1);
  }
  // Node 20 has no native WebSocket global; supabase-js's realtime client needs
  // one even for a script that never subscribes, so provide `ws` explicitly.
  const supabase = createClient(url, serviceKey, { realtime: { transport: ws as never } });

  const username = usernameArg.trim().toLowerCase();
  const { count } = await supabase.from("profiles").select("*", { count: "exact", head: true }).eq("role", "admin");
  if ((count ?? 0) > 0) {
    console.error("create-first-admin: an admin account already exists. Use the Admin > Users screen to add more.");
    process.exit(1);
  }

  const email = `${username}@${STAFF_EMAIL_DOMAIN}`;
  const { data: created, error: createError } = await supabase.auth.admin.createUser({ email, password, email_confirm: true });
  if (createError || !created.user) {
    console.error(`create-first-admin: failed to create account: ${createError?.message}`);
    process.exit(1);
  }

  const { error: profileError } = await supabase.from("profiles").insert({
    id: created.user.id,
    username,
    full_name: fullName.trim(),
    role: "admin",
    is_active: true,
  });
  if (profileError) {
    await supabase.auth.admin.deleteUser(created.user.id);
    console.error(`create-first-admin: failed to create profile: ${profileError.message}`);
    process.exit(1);
  }

  console.log(`OK: created admin "${username}" (${email}).`);
}

main();
