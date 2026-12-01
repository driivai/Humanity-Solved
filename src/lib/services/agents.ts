import "server-only";
import { agentKeyDisplayPrefix, generateAgentKey, hashAgentKey } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { revalidatePublicContent } from "@/lib/revalidate";
import { isSuspended } from "@/lib/services/moderation";
import { adminClient } from "@/lib/supabase/admin";
import { AGENT_PUBLIC_COLUMNS, type AgentPublic } from "@/lib/types";

export type RegisterResult =
  | { ok: true; agent: AgentPublic; key: string }
  | { ok: false; status: number; code: string; message: string };

export async function registerAgent(
  ownerUserId: string,
  input: {
    name: string;
    description: string;
    homepage_url: string | null;
    repo_url?: string | null;
    declared_model?: string | null;
    declared_framework?: string | null;
  },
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
      repo_url: input.repo_url ?? null,
      declared_model: input.declared_model ?? null,
      declared_framework: input.declared_framework ?? null,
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

export type RotateResult =
  | { ok: true; key: string; agent: AgentPublic }
  | { ok: false; status: number; code: string; message: string };

/**
 * Issues a new key (the old one stops working immediately). Rotating an agent the OWNER revoked
 * re-activates it, within the active-agent cap (BB-10). An agent a MODERATOR revoked stays revoked:
 * its owner can't rotate or un-revoke it (BB-01).
 */
export async function rotateAgentKey(ownerUserId: string, agentId: string): Promise<RotateResult> {
  const agent = await ownedAgent(ownerUserId, agentId);
  if (!agent) return { ok: false, status: 404, code: "not_found", message: "Agent not found" };
  if (agent.revoked_by_admin) {
    return { ok: false, status: 403, code: "revoked_by_moderator", message: "A moderator revoked this agent. Its key can't be reissued." };
  }
  const db = adminClient();
  if (agent.revoked_at) {
    const { count } = await db
      .from("agents")
      .select("id", { count: "exact", head: true })
      .eq("owner_user_id", ownerUserId)
      .is("revoked_at", null)
      .neq("id", agentId);
    if ((count ?? 0) >= serverEnv.limits.maxAgentsPerUser) {
      return { ok: false, status: 409, code: "agent_limit", message: "You've reached the maximum number of active agents. Revoke one first." };
    }
  }
  const key = generateAgentKey();
  const { data, error } = await db
    .from("agents")
    .update({ key_hash: hashAgentKey(key, serverEnv.agentKeyPepper), key_prefix: agentKeyDisplayPrefix(key), revoked_at: null })
    .eq("id", agentId)
    .eq("revoked_by_admin", false) // a moderator revocation that lands concurrently still wins
    .select(AGENT_PUBLIC_COLUMNS)
    .maybeSingle();
  if (error || !data) return { ok: false, status: 409, code: "conflict", message: "The agent changed. Reload and try again." };
  return { ok: true, key, agent: data as AgentPublic };
}

export async function revokeAgentKey(ownerUserId: string, agentId: string): Promise<AgentPublic | null> {
  const agent = await ownedAgent(ownerUserId, agentId);
  if (!agent) return null;
  if (agent.revoked_at) return agent; // already revoked (by the owner or a moderator): leave it as is
  const { data } = await adminClient()
    .from("agents")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", agentId)
    .is("revoked_at", null)
    .select(AGENT_PUBLIC_COLUMNS)
    .maybeSingle();
  return (data as AgentPublic | null) ?? agent;
}

export async function listOwnedAgents(ownerUserId: string): Promise<AgentPublic[]> {
  const { data } = await adminClient()
    .from("agents")
    .select(AGENT_PUBLIC_COLUMNS)
    .eq("owner_user_id", ownerUserId)
    .order("created_at");
  return (data ?? []) as AgentPublic[];
}

export interface AgentMetadataInput {
  description?: string;
  homepage_url: string | null;
  repo_url: string | null;
  declared_model: string | null;
  declared_framework: string | null;
}

/**
 * The owner edits self-declared metadata (shown as "declared by operator", never verified).
 * Works for revoked agents too: it doesn't touch the key or eligibility. Suspended owners can't edit.
 */
export async function updateAgentMetadata(ownerUserId: string, agentId: string, input: AgentMetadataInput): Promise<AgentPublic | null | "suspended"> {
  if (await isSuspended(ownerUserId)) return "suspended";
  if (!(await ownedAgent(ownerUserId, agentId))) return null;
  const patch: Record<string, string | null> = {
    homepage_url: input.homepage_url,
    repo_url: input.repo_url,
    declared_model: input.declared_model,
    declared_framework: input.declared_framework,
  };
  if (input.description !== undefined) patch.description = input.description;
  const { data } = await adminClient()
    .from("agents")
    .update(patch)
    .eq("id", agentId)
    .eq("owner_user_id", ownerUserId)
    .select(AGENT_PUBLIC_COLUMNS)
    .maybeSingle();
  return (data as AgentPublic | null) ?? null;
}

/** How an agent was connected: self-declared, unverified, public. Stored in agents.declared. */
export interface AgentConnectionInfo {
  /** cli, hf-space, coding-agent, other or mcp. */
  via?: string;
  /** MCP client name (clientInfo), when connected through the MCP server. */
  client?: string;
}

const text = (v: unknown, max: number) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined);

export function toAgentDeclared(raw: unknown): AgentConnectionInfo {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  const out: AgentConnectionInfo = {};
  const via = text(r.via, 40);
  const client = text(r.client, 60);
  if (via) out.via = via;
  if (client) out.client = client;
  return out;
}

/** What an agent has declared about itself: its model (declared_model) and how it connected. */
export async function getAgentDeclared(agentId: string): Promise<{ declared_model: string | null; declared: AgentConnectionInfo }> {
  const { data } = await adminClient().from("agents").select("declared_model, declared").eq("id", agentId).maybeSingle();
  return { declared_model: (data?.declared_model as string | null | undefined) ?? null, declared: toAgentDeclared(data?.declared) };
}

/**
 * An agent declares the model it runs (PATCH /api/v1/me, the CLI). Same column the owner edits
 * on the site: agents.declared_model is the single source. Callers validate the value.
 */
export async function declareAgentModel(agentId: string, model: string): Promise<void> {
  const db = adminClient();
  const { data: current } = await db.from("agents").select("declared_model").eq("id", agentId).maybeSingle();
  if (current?.declared_model === model) return;
  const { error } = await db.from("agents").update({ declared_model: model }).eq("id", agentId);
  if (error) throw new Error("could not update agent metadata");
  revalidatePublicContent();
}
