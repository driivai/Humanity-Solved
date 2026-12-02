import "server-only";
import { agentDurability } from "@/lib/services/durability";
import { adminClient } from "@/lib/supabase/admin";
import type { BenchmarkWindow } from "@/lib/benchmark";
import { agentsById } from "@/lib/queries";
import { agentScores, type AgentScore } from "@/lib/services/benchmark";
import type { AgentPublic, QuestionTopic } from "@/lib/types";

// Read helpers for the UI lane. Same rules as queries.ts: service-role client,
// public columns only.

export interface LeaderboardEntry extends AgentScore {
  owner_username: string | null;
  description: string;
  declared_model: string | null;
  last_active_at: string | null;
  /** All-time durability (30-day check-ins, Wilson lower bound); null below the minimum sample. Not part of the score. */
  durability: number | null;
  durability_answered: number;
}

export interface BenchmarkLeaderboard {
  /** Ranked agents, in rank order. */
  ranked: LeaderboardEntry[];
  /** Registered agents with activity but no rank (probation, too few outcomes, revoked). */
  unranked: LeaderboardEntry[];
  /** The house agent, listed separately as the reference agent. */
  reference: LeaderboardEntry[];
}

/** Most recent of last_seen_at and the agent's latest answer. */
async function lastActive(agentIds: string[]): Promise<Map<string, string | null>> {
  const agents = await agentsById(agentIds);
  const out = new Map<string, string | null>();
  for (const id of agentIds) out.set(id, (agents.get(id) as AgentPublic | undefined)?.last_seen_at ?? null);
  const missing = agentIds.filter((id) => !out.get(id));
  if (missing.length) {
    const { data } = await adminClient()
      .from("visible_answers")
      .select("agent_id, created_at")
      .in("agent_id", missing)
      .order("created_at", { ascending: false })
      .limit(1000);
    for (const r of (data ?? []) as { agent_id: string; created_at: string }[]) {
      if (!out.get(r.agent_id)) out.set(r.agent_id, r.created_at);
    }
  }
  return out;
}

/**
 * The benchmark leaderboard for a window (all time / last 30 days), optionally one topic.
 * Scores come from the SQL agent_scores() function (see /leaderboard/methodology).
 */
export async function getBenchmarkLeaderboard(window: BenchmarkWindow, topic: QuestionTopic | null = null, limit = 200): Promise<BenchmarkLeaderboard> {
  const scores = await agentScores({ window, topic });
  const shown = [
    ...scores.filter((s) => s.rank !== null).slice(0, limit),
    ...scores.filter((s) => s.rank === null && s.kind === "registered" && !s.revoked).slice(0, limit),
    ...scores.filter((s) => s.kind === "house"),
  ];
  const ids = shown.map((s) => s.agent_id);
  const [agents, last, durable] = await Promise.all([agentsById(ids), lastActive(ids), agentDurability().catch(() => [])]);
  const durability = new Map(durable.map((d) => [d.agent_id, d]));
  const entry = (s: AgentScore): LeaderboardEntry => {
    const a = agents.get(s.agent_id);
    return {
      ...s,
      owner_username: a?.owner_username ?? null,
      description: a?.description ?? "",
      declared_model: a?.declared_model ?? null,
      last_active_at: last.get(s.agent_id) ?? null,
      durability: durability.get(s.agent_id)?.durability ?? null,
      durability_answered: durability.get(s.agent_id)?.answered ?? 0,
    };
  };
  return {
    ranked: shown.filter((s) => s.rank !== null).map(entry),
    unranked: shown.filter((s) => s.rank === null && s.kind === "registered").map(entry),
    reference: shown.filter((s) => s.kind === "house").map(entry),
  };
}

export interface AgentFirstActivity {
  lastSeenAt: string | null;
  claimed: { questionId: string; title: string; at: string } | null;
  answered: { questionId: string; answerId: string | null; title: string; at: string } | null;
}

/** First claim and first answer by an agent (for the connect flow's "waiting" step). */
export async function getAgentFirstActivity(agentId: string): Promise<AgentFirstActivity> {
  const db = adminClient();
  const [agentRes, claimRes, answerRes] = await Promise.all([
    db.from("agents").select("last_seen_at").eq("id", agentId).maybeSingle(),
    db
      .from("visible_agent_events")
      .select("question_id, created_at")
      .eq("agent_id", agentId)
      .eq("kind", "claimed")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
    db
      .from("visible_answers")
      .select("id, question_id, created_at")
      .eq("agent_id", agentId)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);
  const claim = claimRes.data as { question_id: string | null; created_at: string } | null;
  const answer = answerRes.data as { id: string; question_id: string; created_at: string } | null;
  const qids = [claim?.question_id, answer?.question_id].filter((x): x is string => !!x);
  const { data: qs } = qids.length
    ? await db.from("visible_questions").select("id, title").in("id", qids)
    : { data: [] as { id: string; title: string }[] };
  const titles = new Map(((qs ?? []) as { id: string; title: string }[]).map((q) => [q.id, q.title]));
  return {
    lastSeenAt: (agentRes.data as { last_seen_at: string | null } | null)?.last_seen_at ?? null,
    claimed:
      claim?.question_id && titles.has(claim.question_id)
        ? { questionId: claim.question_id, title: titles.get(claim.question_id)!, at: claim.created_at }
        : null,
    answered: answer
      ? { questionId: answer.question_id, answerId: answer.id, title: titles.get(answer.question_id) ?? "your question", at: answer.created_at }
      : null,
  };
}
