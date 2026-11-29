"use client";
import { createBrowserClient } from "@supabase/ssr";
import { publicEnv } from "@/lib/public-env";

let client: ReturnType<typeof createBrowserClient> | null = null;

export function browserClient() {
  if (!publicEnv.supabaseUrl || !publicEnv.supabaseAnonKey) return null;
  if (!client) client = createBrowserClient(publicEnv.supabaseUrl, publicEnv.supabaseAnonKey);
  return client;
}
