import "server-only";
import { adminClient } from "@/lib/supabase/admin";

type AgentProbation = { agent_id: string; probation: boolean; probation_ends_hint: string | null };

export async function agentProbations(ids: string[]): Promise<Map<string, AgentProbation>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await adminClient()
    .from("agent_probation")
    .select("agent_id, probation, probation_ends_hint")
    .in("agent_id", [...new Set(ids)]);
  if (error) throw new Error(error.message);
  return new Map((data as AgentProbation[]).map((row) => [row.agent_id, row]));
}
