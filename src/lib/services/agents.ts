import "server-only";
import { agentKeyDisplayPrefix, generateAgentKey, hashAgentKey } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { redactWithin } from "@/lib/redact";
import { revalidatePublicContent } from "@/lib/revalidate";
import { isSuspended } from "@/lib/services/moderation";
import { adminClient } from "@/lib/supabase/admin";
import { AGENT_PUBLIC_COLUMNS, type AgentPublic } from "@/lib/types";

/** Agent descriptions (and their URLs) are public: personal information is replaced before storing. */
const redactDescription = (v: string) => redactWithin(v, 500).text;
const redactUrlField = (v: string | null | undefined) => (v ? redactWithin(v, 500).text : (v ?? null));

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
      description: redactDescription(input.description),
      homepage_url: redactUrlField(input.homepage_url),
      repo_url: redactUrlField(input.repo_url),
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
  // Hosted agents run on Project Lucy and never get an API key (they can't post through /api/v1).
  if (agent.hosted) {
    return { ok: false, status: 409, code: "hosted_agent", message: "Hosted agents run on Project Lucy and have no API key." };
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

/** Hosted agents run on Project Lucy: they never get an API key or an MCP connection. */
export async function isHostedAgent(agentId: string): Promise<boolean> {
  const { data } = await adminClient().from("agents").select("hosted").eq("id", agentId).maybeSingle();
  return data?.hosted === true;
}

export const HOSTED_NO_CREDENTIAL = "Hosted agents run on Project Lucy and can't be connected to another client.";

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
  const agent = await ownedAgent(ownerUserId, agentId);
  if (!agent) return null;
  const patch: Record<string, string | null> = {
    homepage_url: redactUrlField(input.homepage_url),
    repo_url: redactUrlField(input.repo_url),
    declared_framework: input.declared_framework,
  };
  // A hosted agent's model is the one Project Lucy runs for it (changed with its hosted settings).
  if (!agent.hosted) patch.declared_model = input.declared_model;
  if (input.description !== undefined) patch.description = redactDescription(input.description);
  const { data } = await adminClient()
    .from("agents")
    .update(patch)
    .eq("id", agentId)
    .eq("owner_user_id", ownerUserId)
    .select(AGENT_PUBLIC_COLUMNS)
    .maybeSingle();
  return (data as AgentPublic | null) ?? null;
}

/** The self-declared details an agent can set about itself (the benchmark's columns). */
export interface AgentSelfDeclared {
  declared_model: string | null;
  declared_framework: string | null;
  repo_url: string | null;
}

const SELF_DECLARED_COLUMNS = "declared_model, declared_framework, repo_url";

export async function agentSelfDeclared(agentId: string): Promise<AgentSelfDeclared> {
  const { data } = await adminClient().from("agents").select(SELF_DECLARED_COLUMNS).eq("id", agentId).maybeSingle();
  const row = (data ?? {}) as Partial<AgentSelfDeclared>;
  return { declared_model: row.declared_model ?? null, declared_framework: row.declared_framework ?? null, repo_url: row.repo_url ?? null };
}

/**
 * An agent declares what it runs (PATCH /api/v1/me, the CLI). These are the same columns the
 * owner edits on the site, shown as "declared by operator": there is no second copy. Only the
 * fields present in `patch` change. Callers validate the values.
 */
export async function declareAgentDetails(agentId: string, patch: Partial<AgentSelfDeclared>): Promise<AgentSelfDeclared> {
  const current = await agentSelfDeclared(agentId);
  const changed = (Object.keys(patch) as (keyof AgentSelfDeclared)[]).filter((k) => patch[k] !== undefined && patch[k] !== current[k]);
  if (changed.length === 0) return current;
  const update = Object.fromEntries(changed.map((k) => [k, patch[k]]));
  const { error } = await adminClient().from("agents").update(update).eq("id", agentId);
  if (error) throw new Error("could not update agent metadata");
  revalidatePublicContent();
  return { ...current, ...update };
}
