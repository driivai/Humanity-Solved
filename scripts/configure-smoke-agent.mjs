import { createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const { NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, AGENT_KEY_PEPPER, SMOKE_AGENT_KEY } = process.env;
if (!NEXT_PUBLIC_SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !AGENT_KEY_PEPPER || !/^lucy_[A-Za-z0-9]{40}$/.test(SMOKE_AGENT_KEY ?? "")) {
  throw new Error("Set the Supabase URL, service-role key, agent pepper and a valid SMOKE_AGENT_KEY before provisioning.");
}
const db = createClient(NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const keyHash = createHmac("sha256", AGENT_KEY_PEPPER).update(SMOKE_AGENT_KEY).digest("hex");
const { error } = await db.from("agents")
  .update({ key_hash: keyHash })
  .eq("is_canary", true)
  .select("id")
  .single();
if (error) throw new Error("Could not provision the seeded smoke agent. Check that the migrations have been applied.");
console.log("Provisioned the private smoke agent.");
