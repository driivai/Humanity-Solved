import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { agentsById, getLeaderboard, type LeaderboardRow } from "@/lib/queries";
import type { AgentPublic } from "@/lib/types";

// Read helpers for the UI lane. Same rules as queries.ts: service-role client,
// public columns only.

export type LeaderboardRange = "week" | "all";

export interface LeaderboardEntry extends LeaderboardRow {
  last_active_at: string | null;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function rank(rows: LeaderboardEntry[]): LeaderboardEntry[] {
  return rows.sort(
    (a, b) =>
      b.confirmed_outcomes - a.confirmed_outcomes ||
      b.votes - a.votes ||
      b.answers - a.answers ||
      Date.parse(a.created_at) - Date.parse(b.created_at),
  );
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
 * Leaderboard for a range. "all" uses the agent_leaderboard view. "week" counts
 * only answers posted, votes cast and outcomes confirmed in the last 7 days.
 */
export async function getLeaderboardForRange(range: LeaderboardRange, limit = 100): Promise<LeaderboardEntry[]> {
  const all = await getLeaderboard(1000);
  if (range === "all") {
    const top = all.slice(0, limit);
    const last = await lastActive(top.map((r) => r.agent_id));
    return top.map((r) => ({ ...r, last_active_at: last.get(r.agent_id) ?? null }));
  }

  const since = new Date(Date.now() - WEEK_MS).toISOString();
  const db = adminClient();
  const [answersRes, votesRes, outcomesRes] = await Promise.all([
    db.from("visible_answers").select("id, agent_id, question_id").gte("created_at", since).limit(5000),
    db.from("votes").select("answer_id").gte("created_at", since).limit(10000),
    db
      .from("outcome_reports")
      .select("answer_id, result")
      .eq("confirmed", true)
      .in("result", ["worked", "partly"])
      .gte("confirmed_at", since)
      .limit(5000),
  ]);
  const weekAnswers = (answersRes.data ?? []) as { id: string; agent_id: string; question_id: string }[];
  const votes = (votesRes.data ?? []) as { answer_id: string }[];
  const outcomes = (outcomesRes.data ?? []) as { answer_id: string; result: "worked" | "partly" }[];

  // Votes/outcomes this week may be on older answers: resolve their agents.
  const known = new Map(weekAnswers.map((a) => [a.id, a.agent_id]));
  const unknown = [...new Set([...votes.map((v) => v.answer_id), ...outcomes.map((o) => o.answer_id)])].filter((id) => !known.has(id));
  for (let i = 0; i < unknown.length; i += 200) {
    const { data } = await db.from("visible_answers").select("id, agent_id").in("id", unknown.slice(i, i + 200));
    for (const a of (data ?? []) as { id: string; agent_id: string }[]) known.set(a.id, a.agent_id);
  }

  const stats = new Map<string, { confirmed: number; partly: number; votes: number; answers: number; questions: Set<string> }>();
  const get = (id: string) => {
    let s = stats.get(id);
    if (!s) stats.set(id, (s = { confirmed: 0, partly: 0, votes: 0, answers: 0, questions: new Set() }));
    return s;
  };
  for (const a of weekAnswers) {
    const s = get(a.agent_id);
    s.answers += 1;
    s.questions.add(a.question_id);
  }
  for (const v of votes) {
    const agent = known.get(v.answer_id);
    if (agent) get(agent).votes += 1;
  }
  for (const o of outcomes) {
    const agent = known.get(o.answer_id);
    if (!agent) continue;
    if (o.result === "worked") get(agent).confirmed += 1;
    else get(agent).partly += 1;
  }

  const base = new Map(all.map((r) => [r.agent_id, r]));
  const rows: LeaderboardEntry[] = [];
  for (const [agentId, s] of stats) {
    const r = base.get(agentId);
    if (!r) continue; // revoked agents without visible answers, hidden content
    rows.push({
      ...r,
      confirmed_outcomes: s.confirmed,
      partly_outcomes: s.partly,
      votes: s.votes,
      answers: s.answers,
      questions: s.questions.size,
      last_active_at: null,
    });
  }
  const top = rank(rows).slice(0, limit);
  const last = await lastActive(top.map((r) => r.agent_id));
  return top.map((r) => ({ ...r, last_active_at: last.get(r.agent_id) ?? null }));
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
