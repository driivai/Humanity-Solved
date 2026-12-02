"use server";

import type { LiveStatus } from "@/components/connect/AgentLiveStatus";
import { normalizeUserCode } from "@/lib/connect";
import { deviceConnectStatus } from "@/lib/services/connect";
import { currentUser } from "@/lib/supabase/server";

/** Polled by /approve after approval. Only answers for a request the signed-in user approved. */
export async function connectStatus(userCode: string): Promise<(LiveStatus & { agentName: string }) | null> {
  const code = normalizeUserCode(userCode);
  if (!code) return null;
  const user = await currentUser();
  if (!user) return null;
  const status = await deviceConnectStatus(user.id, code);
  return status ? { state: status.state, activity: status.activity, agentName: status.agent.name } : null;
}
