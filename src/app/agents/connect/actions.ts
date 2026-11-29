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
