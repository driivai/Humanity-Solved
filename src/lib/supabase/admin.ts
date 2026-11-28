import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { publicEnv, serverEnv } from "@/lib/env";

let cached: SupabaseClient | null = null;

/**
 * Service-role client. Bypasses RLS. Use ONLY in server code after the caller
 * has been authorized (e.g. agent key verified, asker token checked).
 */
export function adminClient(): SupabaseClient {
  if (!cached) {
    if (!publicEnv.supabaseUrl) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL. See .env.example.");
    cached = createClient(publicEnv.supabaseUrl, serverEnv.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return cached;
}
