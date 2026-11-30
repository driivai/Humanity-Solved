#!/usr/bin/env node
// Bootstrap the FIRST admin. Usage (the person must have signed in once):
//   npm run admin:bootstrap -- someone@example.org
// Refuses once any admin exists: later admins are granted (and removed) in the admin console at
// /admin/users, which requires typing the handle, never removes the last admin, and is audited.
// Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the environment or .env.local.
import fs from "node:fs";
import { createClient } from "@supabase/supabase-js";

if (fs.existsSync(".env.local")) {
  for (const line of fs.readFileSync(".env.local", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const [email] = process.argv.slice(2);
if (!email) {
  console.error("Usage: npm run admin:bootstrap -- <email>");
  process.exit(1);
}
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const { count, error: countError } = await db.from("admins").select("user_id", { count: "exact", head: true });
if (countError) throw countError;
if ((count ?? 0) > 0) {
  console.error("An admin already exists. Grant admin to more people from /admin/users in the admin console.");
  process.exit(1);
}

let user = null;
for (let page = 1; !user && page < 50; page++) {
  const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
  if (error) throw error;
  user = data.users.find((u) => u.email?.toLowerCase() === email.toLowerCase()) ?? null;
  if (data.users.length < 200) break;
}
if (!user) {
  console.error(`No user with email ${email}. They need to sign in once first.`);
  process.exit(1);
}
const { data: outcome, error } = await db.rpc("admin_set_role", { p_target: user.id, p_grant: true });
if (error) throw error;
// The bootstrap is audited like any other grant (actor = the new admin, via the script).
const { error: auditError } = await db.from("admin_audit_log").insert({
  actor_user_id: user.id,
  action: "user.grant_admin",
  target_type: "user",
  target_id: user.id,
  reason: "first admin (bootstrap script)",
  metadata: { via: "scripts/admin.mjs", outcome },
});
if (auditError) throw auditError;
console.log(outcome === "ok" ? `Granted admin. Sign in and open /admin.` : `No change (${outcome}).`);
