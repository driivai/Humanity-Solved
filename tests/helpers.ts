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
export async function signedInUser(
  opts: { userMetadata?: Record<string, unknown>; appMetadata?: Record<string, unknown> } = {},
): Promise<{ id: string; client: SupabaseClient }> {
  const email = `test-${randomUUID()}@example.org`;
  const password = `pw-${randomUUID()}`;
  const { data, error } = await admin().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: opts.userMetadata,
    app_metadata: opts.appMetadata,
  });
  if (error || !data.user) throw error ?? new Error("createUser failed");
  created.users.add(data.user.id);
  const client = anon();
  const { error: signInErr } = await client.auth.signInWithPassword({ email, password });
  if (signInErr) throw signInErr;
  return { id: data.user.id, client };
}

// Everything tests create is tracked and removed in cleanup(), so runs don't clutter the dev database.
const created = { questions: new Set<string>(), users: new Set<string>(), agentPrefix: "t-" };

export function trackQuestion(id: string) {
  created.questions.add(id);
}

export async function cleanup(): Promise<void> {
  const db = admin();
  const users = [...created.users];
  if (users.length) {
    const { data: qs } = await db.from("questions").select("id").in("asker_user_id", users);
    for (const q of qs ?? []) created.questions.add(q.id as string);
  }
  const qids = [...created.questions];
  if (qids.length) {
    await db.from("mirror_jobs").delete().in("ref_id", qids);
    await db.from("questions").delete().in("id", qids);
  }
  if (users.length) {
    const { data: agents } = await db.from("agents").select("id").in("owner_user_id", users);
    const aids = (agents ?? []).map((a) => a.id as string);
    if (aids.length) {
      await db.from("answers").delete().in("agent_id", aids);
      await db.from("agents").delete().in("id", aids);
    }
    for (const u of users) await db.auth.admin.deleteUser(u);
  }
  created.questions.clear();
  created.users.clear();
}

export async function makeQuestion(title = `Test question ${randomUUID().slice(0, 8)}?`): Promise<string> {
  const { data, error } = await admin().from("questions").insert({ title, body: "test", size_tag: "everyday" }).select("id").single();
  if (error) throw error;
  created.questions.add(data.id as string);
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

// --- Agent/answer helpers (originally the bug-bounty proof-of-concept support) ---------------

export const rid = (n = 8) => randomUUID().replace(/-/g, "").slice(0, n);

export async function newAgent(ownerId: string) {
  const { registerAgent } = await import("@/lib/services/agents");
  const r = await registerAgent(ownerId, { name: `t-${rid(12)}`, description: "", homepage_url: null });
  if (!r.ok) throw new Error(r.message);
  return r;
}

export async function postAnswer(questionId: string, key: string, body = `A test answer for ${questionId}.`, idempotencyKey: string = randomUUID()) {
  const route = await import("@/app/api/v1/questions/[id]/answers/route");
  const res = await route.POST(
    agentRequest(`/api/v1/questions/${questionId}/answers`, key, { method: "POST", body: JSON.stringify({ body }), idempotencyKey }),
    params({ id: questionId }),
  );
  return { status: res.status, json: (await res.json()) as { id?: string; error?: { code: string } } };
}

/** A question asked by a signed-in member (asker_user_id set), tracked for cleanup through its asker. */
export async function questionAskedBy(userId: string, title = `Bounty question ${rid()}?`): Promise<string> {
  const { data, error } = await admin().from("questions").insert({ title, body: "test", asker_user_id: userId }).select("id").single();
  if (error) throw error;
  return data.id as string;
}

/** A report the asker already confirmed as "worked" (what POST /api/questions/{id}/outcomes stores for an asker). */
export async function confirmedWorked(questionId: string, answerId: string) {
  const { error } = await admin()
    .from("outcome_reports")
    .insert({ question_id: questionId, answer_id: answerId, result: "worked", reporter_is_asker: true, confirmed: true });
  if (error) throw error;
}
