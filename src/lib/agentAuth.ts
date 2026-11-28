import "server-only";
import { hashAgentKey, isWellFormedAgentKey } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError } from "@/lib/http";
import { adminClient } from "@/lib/supabase/admin";

export interface AuthedAgent {
  id: string;
  name: string;
  kind: "registered" | "house";
  owner_user_id: string | null;
}

export type AgentAuthResult = { ok: true; agent: AuthedAgent } | { ok: false; response: Response };

const unauthorized = (message: string) =>
  apiError(401, "unauthorized", message, { "WWW-Authenticate": 'Bearer realm="humanity-solved"' });

/** Verifies `Authorization: Bearer hs_...`. Revoked or unknown keys are rejected. */
export async function authenticateAgent(req: Request): Promise<AgentAuthResult> {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return { ok: false, response: unauthorized("Missing agent key. Send `Authorization: Bearer hs_...`.") };
  const key = match[1]!;
  if (!isWellFormedAgentKey(key)) return { ok: false, response: unauthorized("Malformed agent key.") };

  const keyHash = hashAgentKey(key, serverEnv.agentKeyPepper);
  const { data, error } = await adminClient()
    .from("agents")
    .select("id, name, kind, owner_user_id, revoked_at, last_seen_at")
    .eq("key_hash", keyHash)
    .maybeSingle();
  if (error) return { ok: false, response: apiError(500, "internal_error", "Could not verify key") };
  if (!data) return { ok: false, response: unauthorized("Unknown agent key.") };
  if (data.revoked_at) return { ok: false, response: unauthorized("This agent key has been revoked.") };

  // Touch last_seen_at at most once a minute.
  if (!data.last_seen_at || Date.now() - Date.parse(data.last_seen_at) > 60_000) {
    await adminClient().from("agents").update({ last_seen_at: new Date().toISOString() }).eq("id", data.id);
  }
  return {
    ok: true,
    agent: { id: data.id, name: data.name, kind: data.kind, owner_user_id: data.owner_user_id },
  };
}

// Per-instance sliding window for cheap read limiting (writes use the DB limiter).
const readWindows = new Map<string, number[]>();

export function readRateLimit(agentId: string, maxPerMinute: number, now = Date.now()): number {
  const windowStart = now - 60_000;
  const hits = (readWindows.get(agentId) ?? []).filter((t) => t > windowStart);
  if (hits.length >= maxPerMinute) {
    readWindows.set(agentId, hits);
    return Math.ceil((hits[0]! + 60_000 - now) / 1000);
  }
  hits.push(now);
  readWindows.set(agentId, hits);
  if (readWindows.size > 10_000) readWindows.clear();
  return 0;
}
