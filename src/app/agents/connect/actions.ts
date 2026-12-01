"use server";

import { listOwnedAgents } from "@/lib/services/agents";
import { currentUser } from "@/lib/supabase/server";
import { getAgentFirstActivity, type AgentFirstActivity } from "@/lib/uiQueries";

/** Polled by the connect flow's step 4. Only works for agents the signed-in user owns. */
export async function agentActivity(agentId: string): Promise<AgentFirstActivity | null> {
  if (typeof agentId !== "string" || !/^[0-9a-f-]{36}$/i.test(agentId)) return null;
  const user = await currentUser();
  if (!user) return null;
  const owned = await listOwnedAgents(user.id);
  if (!owned.some((a) => a.id === agentId)) return null;
  return getAgentFirstActivity(agentId);
}

export interface McpConnectionStatus {
  agentName: string;
  clientName: string;
  lastSeenAt: string | null;
}

/** "Test connection" on /agents/connect: the signed-in user's active MCP connections. Null when signed out. */
export async function mcpConnections(): Promise<McpConnectionStatus[] | null> {
  const user = await currentUser();
  if (!user) return null;
  const { listConnections } = await import("@/lib/services/oauth");
  return (await listConnections({ userId: user.id })).map((c) => ({
    agentName: c.agent_name,
    clientName: c.client_name,
    lastSeenAt: c.last_used_at ?? c.agent_last_seen_at,
  }));
}
