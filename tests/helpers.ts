import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
export const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
export const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";

/** True when a Supabase stack (e.g. `supabase start`) is reachable with the configured env. */
export async function supabaseAvailable(): Promise<boolean> {
  if (!SUPABASE_URL || !ANON_KEY || !SERVICE_KEY || !process.env.AGENT_KEY_PEPPER) return false;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/health`, { headers: { apikey: ANON_KEY }, signal: AbortSignal.timeout(3000) });
    return res.ok;
  } catch {
    return false;
  }
}

export function admin(): SupabaseClient {
  return createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function anon(): SupabaseClient {
  return createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Creates a confirmed user and returns a client signed in as them (RLS applies). */
export async function signedInUser(): Promise<{ id: string; client: SupabaseClient }> {
  const email = `test-${randomUUID()}@example.org`;
  const password = `pw-${randomUUID()}`;
  const { data, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("createUser failed");
  const client = anon();
  const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
  if (signInErr) throw signInErr;
  return { id: data.user.id, client };
}

export async function makeQuestion(title = `Test question ${randomUUID().slice(0, 8)}?`): Promise<string> {
  const { data, error } = await admin().from("questions").insert({ title, body: "test", size_tag: "everyday" }).select("id").single();
  if (error) throw error;
  return data.id as string;
}

export function agentRequest(url: string, key: string, init: RequestInit & { idempotencyKey?: string } = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${key}`);
  if (init.idempotencyKey) headers.set("idempotency-key", init.idempotencyKey);
  if (init.body) headers.set("content-type", "application/json");
  return new Request(`http://localhost:3000${url}`, { ...init, headers });
}

export const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
