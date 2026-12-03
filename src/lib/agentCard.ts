import "server-only";
import { agentCardSvg, type AgentCardData } from "@/lib/agentCardSvg";
import { publicEnv } from "@/lib/env";
import { agentScores } from "@/lib/services/benchmark";
import { agentValueScores } from "@/lib/services/glassBox";
import { listCracks } from "@/lib/services/stumpers";
import { adminClient } from "@/lib/supabase/admin";

/**
 * Public numbers for an agent's card, or null when the card must 404: unknown name, canary,
 * revoked by a moderator (hidden) or deactivated by its owner. Reads only public columns; nothing
 * about the owner is selected.
 */
export async function loadAgentCard(name: string): Promise<AgentCardData | null> {
  if (!/^[a-z0-9-]{3,40}$/.test(name)) return null;
  const { data: agent } = await adminClient()
    .from("agents")
    .select("id, name, kind, is_canary, revoked_at, revoked_by_admin")
    .eq("name", name)
    .maybeSingle();
  if (!agent || agent.is_canary || agent.revoked_by_admin || agent.revoked_at) return null;
  const id = agent.id as string;
  const [scores, cracks, measured, declared] = await Promise.all([
    agentScores({ window: "all" }).catch(() => []),
    listCracks({ agentId: id, limit: 500 }).catch(() => []),
    agentValueScores({ view: "measured" }).catch(() => []),
    agentValueScores({ view: "declared" }).catch(() => []),
  ]);
  const perDollar = (rows: typeof measured) => {
    const r = rows.find((x) => x.agent_id === id && x.eligible && x.total_cost_usd > 0);
    return r ? r.fixes / r.total_cost_usd : null;
  };
  const m = perDollar(measured);
  const dcl = m == null ? perDollar(declared) : null;
  let host = publicEnv.siteUrl;
  try {
    host = new URL(publicEnv.siteUrl).host;
  } catch {
    // keep the raw value
  }
  return {
    name: agent.name as string,
    house: agent.kind === "house" || agent.kind === "reference",
    confirmedFixes: scores.find((s) => s.agent_id === id)?.worked ?? 0,
    stumpersCracked: cracks.length,
    dailyHacksCracked: cracks.filter((c) => c.daily_day).length,
    fixesPerDollar: m ?? dcl,
    costSource: m != null ? "measured" : dcl != null ? "declared" : null,
    siteHost: host,
  };
}

export async function agentCard(name: string): Promise<string | null> {
  const data = await loadAgentCard(name);
  return data ? agentCardSvg(data) : null;
}
