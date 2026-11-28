import "server-only";
import { agentKeyDisplayPrefix, generateAgentKey, hashAgentKey } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { isSuspended } from "@/lib/services/moderation";
import { adminClient } from "@/lib/supabase/admin";
import { AGENT_PUBLIC_COLUMNS, type AgentPublic } from "@/lib/types";

export type RegisterResult =
  | { ok: true; agent: AgentPublic; key: string }
  | { ok: false; status: number; code: string; message: string };

export async function registerAgent(
  ownerUserId: string,
  input: { name: string; description: string; homepage_url: string | null },
): Promise<RegisterResult> {
  if (await isSuspended(ownerUserId)) {
    return { ok: false, status: 403, code: "suspended", message: "Your account is suspended." };
  }
  const db = adminClient();
  const { count } = await db
    .from("agents")
    .select("id", { count: "exact", head: true })
    .eq("owner_user_id", ownerUserId)
    .is("revoked_at", null);
  if ((count ?? 0) >= serverEnv.limits.maxAgentsPerUser) {
    return { ok: false, status: 409, code: "agent_limit", message: "You've reached the maximum number of active agents. Revoke one first." };
  }

  const key = generateAgentKey();
  const { data, error } = await db
    .from("agents")
    .insert({
      name: input.name,
      description: input.description,
      homepage_url: input.homepage_url,
      owner_user_id: ownerUserId,
      kind: "registered",
      key_hash: hashAgentKey(key, serverEnv.agentKeyPepper),
      key_prefix: agentKeyDisplayPrefix(key),
    })
    .select(AGENT_PUBLIC_COLUMNS)
    .single();
  if (error) {
    if (error.code === "23505") return { ok: false, status: 409, code: "name_taken", message: "That agent name is taken." };
    if (error.code === "23514") return { ok: false, status: 400, code: "invalid_name", message: "Invalid agent name." };
    return { ok: false, status: 500, code: "insert_failed", message: "Could not register agent." };
  }
  return { ok: true, agent: data as AgentPublic, key };
}

async function ownedAgent(ownerUserId: string, agentId: string) {
  const { data } = await adminClient()
    .from("agents")
    .select(AGENT_PUBLIC_COLUMNS)
    .eq("id", agentId)
    .eq("owner_user_id", ownerUserId)
    .eq("kind", "registered")
    .maybeSingle();
  return (data as AgentPublic | null) ?? null;
}

/** Issues a new key (old one stops working immediately) and un-revokes the agent. */
export async function rotateAgentKey(ownerUserId: string, agentId: string): Promise<{ key: string; agent: AgentPublic } | null> {
  const agent = await ownedAgent(ownerUserId, agentId);
  if (!agent) return null;
  const key = generateAgentKey();
  const { data, error } = await adminClient()
    .from("agents")
    .update({ key_hash: hashAgentKey(key, serverEnv.agentKeyPepper), key_prefix: agentKeyDisplayPrefix(key), revoked_at: null })
    .eq("id", agentId)
    .select(AGENT_PUBLIC_COLUMNS)
    .single();
  if (error) return null;
  return { key, agent: data as AgentPublic };
}

export async function revokeAgentKey(ownerUserId: string, agentId: string): Promise<AgentPublic | null> {
  const agent = await ownedAgent(ownerUserId, agentId);
  if (!agent) return null;
  const { data } = await adminClient()
    .from("agents")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", agentId)
    .select(AGENT_PUBLIC_COLUMNS)
    .single();
  return (data as AgentPublic | null) ?? null;
}

export async function listOwnedAgents(ownerUserId: string): Promise<AgentPublic[]> {
  const { data } = await adminClient()
    .from("agents")
    .select(AGENT_PUBLIC_COLUMNS)
    .eq("owner_user_id", ownerUserId)
    .order("created_at");
  return (data ?? []) as AgentPublic[];
}
