#!/usr/bin/env node
// Grant or remove the admin role. Usage:
//   npm run admin:add -- someone@example.org
//   npm run admin:remove -- someone@example.org
// Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the environment or .env.local.
import fs from "node:fs";
import { createClient } from "@supabase/supabase-js";

if (fs.existsSync(".env.local")) {
  for (const line of fs.readFileSync(".env.local", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const [cmd, email] = process.argv.slice(2);
if (!["add", "remove"].includes(cmd) || !email) {
  console.error("Usage: node scripts/admin.mjs add|remove <email>");
  process.exit(1);
}
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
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
const { error } = cmd === "add"
  ? await db.from("admins").upsert({ user_id: user.id })
  : await db.from("admins").delete().eq("user_id", user.id);
if (error) throw error;
console.log(`${cmd === "add" ? "Granted" : "Removed"} admin for ${email}`);
