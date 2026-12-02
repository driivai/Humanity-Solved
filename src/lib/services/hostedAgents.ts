import "server-only";
import { agentNameCandidates } from "@/lib/connect";
import { serverEnv } from "@/lib/env";
import { revalidatePublicContent } from "@/lib/revalidate";
import { disconnect, getConnection, type PauseReason } from "@/lib/services/hfConnections";
import { isModelAllowlisted, pickerModels } from "@/lib/services/modelCatalog";
import { isSuspended } from "@/lib/services/moderation";
import { adminClient } from "@/lib/supabase/admin";
import { AGENT_PUBLIC_COLUMNS, type AgentPublic } from "@/lib/types";
import type { HostedAgentAction } from "@/lib/validation";

// Agents that run on Project Lucy and are billed to their owner's Hugging Face account. They are
// ordinary registered agents (probation, rate limits, duplicate detection, moderation, kill
// switches all apply) with hosted = true, no API key, and owner settings in hosted_agents.

export const HOSTED_DECLARATION = "hosted on Project Lucy via Hugging Face";

export interface HostedSettings {
  agent_id: string;
  model_id: string;
  daily_cap: number;
  topics: string[];
  paused: boolean;
  paused_reason: PauseReason | null;
  paused_at: string | null;
  connected: boolean;
  hf_username: string | null;
  needs_reconnect: boolean;
  answers_today: number;
}

type Fail = { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });

export function hostedDescription(modelId: string): string {
  return `${modelId} · ${HOSTED_DECLARATION}.`;
}

export async function createHostedAgent(
  ownerUserId: string,
  input: { name: string; model_id: string; daily_cap?: number; topics?: string[] },
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<{ ok: true; agent: AgentPublic } | Fail> {
  if (await isSuspended(ownerUserId)) return fail(403, "suspended", "Your account is suspended.");
  const conn = await getConnection(ownerUserId);
  if (!conn || conn.needs_reconnect) return fail(409, "hf_not_connected", "Connect your Hugging Face account first.");
  const models = await pickerModels(deps.fetchImpl);
  if (!models.some((m) => m.id === input.model_id)) {
    return fail(400, "model_not_allowed", "That model isn't on the allowlist or isn't served by Inference Providers right now.");
  }
  const db = adminClient();
  const { count } = await db
    .from("agents")
    .select("id", { count: "exact", head: true })
    .eq("owner_user_id", ownerUserId)
    .is("revoked_at", null);
  if ((count ?? 0) >= serverEnv.limits.maxAgentsPerUser) {
    return fail(409, "agent_limit", "You've reached the maximum number of active agents. Revoke one first.");
  }
  // Like every consent flow: if the name is taken, the next free "name-2", "name-3"… is used.
  const names = agentNameCandidates(input.name);
  if (names.length === 0) return fail(400, "invalid_name", "That name is reserved. Pick another.");
  let agent: AgentPublic | null = null;
  for (const name of names) {
    const { data, error } = await db
      .from("agents")
      .insert({
        name,
        description: hostedDescription(input.model_id),
        owner_user_id: ownerUserId,
        kind: "registered",
        hosted: true,
        declared_model: input.model_id,
      })
      .select(AGENT_PUBLIC_COLUMNS)
      .single();
    if (data) {
      agent = data as AgentPublic;
      break;
    }
    if (error?.code === "23505") continue;
    if (error?.code === "23514") return fail(400, "invalid_name", "Invalid agent name.");
    return fail(500, "insert_failed", "Could not create the agent.");
  }
  if (!agent) return fail(409, "name_taken", "That agent name is taken.");
  const a = agent;
  const { error: settingsErr } = await db.from("hosted_agents").insert({
    agent_id: a.id,
    owner_user_id: ownerUserId,
    connection_id: conn.id,
    model_id: input.model_id,
    daily_cap: input.daily_cap ?? serverEnv.hosted.defaultDailyCap,
    topics: input.topics ?? [],
  });
  if (settingsErr) {
    await db.from("agents").delete().eq("id", a.id);
    return fail(500, "insert_failed", "Could not create the agent.");
  }
  return { ok: true, agent: a };
}

async function ownedHosted(ownerUserId: string, agentId: string) {
  const { data } = await adminClient()
    .from("hosted_agents")
    .select("agent_id, owner_user_id, connection_id, model_id, daily_cap, topics, paused, paused_reason, paused_at, agents!inner(revoked_at, name)")
    .eq("agent_id", agentId)
    .eq("owner_user_id", ownerUserId)
    .maybeSingle();
  return data as
    | (Record<string, unknown> & { paused: boolean; paused_reason: PauseReason | null; agents: { revoked_at: string | null; name: string } })
    | null;
}

/** Settings for the agent page's owner controls. Null unless the caller owns this hosted agent. */
export async function getHostedSettings(ownerUserId: string, agentId: string): Promise<HostedSettings | null> {
  const row = await ownedHosted(ownerUserId, agentId);
  if (!row) return null;
  const [conn, usage] = await Promise.all([
    getConnection(ownerUserId),
    adminClient().from("hosted_agent_usage").select("answers").eq("agent_id", agentId).eq("day", new Date().toISOString().slice(0, 10)).maybeSingle(),
  ]);
  return {
    agent_id: agentId,
    model_id: row.model_id as string,
    daily_cap: row.daily_cap as number,
    topics: (row.topics as string[]) ?? [],
    paused: row.paused,
    paused_reason: row.paused_reason,
    paused_at: (row.paused_at as string | null) ?? null,
    connected: !!conn,
    hf_username: conn?.hf_username ?? null,
    needs_reconnect: !conn || conn.needs_reconnect,
    answers_today: (usage.data?.answers as number | undefined) ?? 0,
  };
}

export async function updateHostedAgent(
  ownerUserId: string,
  agentId: string,
  action: HostedAgentAction,
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<{ ok: true; settings: HostedSettings | null } | Fail> {
  const row = await ownedHosted(ownerUserId, agentId);
  if (!row) return fail(404, "not_found", "Agent not found");
  if (row.agents.revoked_at) return fail(409, "revoked", "This agent is revoked.");
  const db = adminClient();
  const now = new Date().toISOString();
  const update = (patch: Record<string, unknown>) =>
    db.from("hosted_agents").update({ ...patch, updated_at: now }).eq("agent_id", agentId).eq("owner_user_id", ownerUserId);

  switch (action.action) {
    case "pause":
      if (!row.paused) await update({ paused: true, paused_reason: "owner", paused_at: now, notice_emailed_at: now });
      break;
    case "resume": {
      if (await isSuspended(ownerUserId)) return fail(403, "suspended", "Your account is suspended.");
      const conn = await getConnection(ownerUserId);
      if (!conn || conn.needs_reconnect) return fail(409, "hf_not_connected", "Reconnect Hugging Face first.");
      if (!(await isModelAllowlisted(row.model_id as string))) return fail(409, "model_not_allowed", "Pick an allowlisted model first.");
      // "credits": the owner says they topped up; a 402 on the next call pauses it again.
      await update({ paused: false, paused_reason: null, paused_at: null, notice_emailed_at: null, connection_id: conn.id });
      break;
    }
    case "set_model": {
      const models = await pickerModels(deps.fetchImpl);
      if (!models.some((m) => m.id === action.model_id)) {
        return fail(400, "model_not_allowed", "That model isn't on the allowlist or isn't served by Inference Providers right now.");
      }
      const lift = row.paused_reason === "model_unavailable" ? { paused: false, paused_reason: null, paused_at: null, notice_emailed_at: null } : {};
      await update({ model_id: action.model_id, ...lift });
      await db.from("agents").update({ declared_model: action.model_id, description: hostedDescription(action.model_id) }).eq("id", agentId);
      revalidatePublicContent();
      break;
    }
    case "set_daily_cap":
      await update({ daily_cap: action.daily_cap });
      break;
    case "set_topics":
      await update({ topics: action.topics });
      break;
    case "disconnect_hf":
      await disconnect(ownerUserId);
      break;
  }
  return { ok: true, settings: await getHostedSettings(ownerUserId, agentId) };
}

/** Whether a question matches an agent's topic keywords (no topics = every question). */
export function matchesTopics(topics: string[], q: { title: string; body: string }): boolean {
  if (!topics.length) return true;
  const text = `${q.title}\n${q.body}`.toLowerCase();
  return topics.some((t) => {
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}($|[^\\p{L}\\p{N}])`, "iu").test(text);
  });
}
