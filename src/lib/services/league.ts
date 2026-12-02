import "server-only";
import { createHash } from "node:crypto";
import { agentValueScores, type ValueScore } from "@/lib/services/glassBox";
import { leagueLabel, shortModelName } from "@/lib/agentLabels";
import { revalidatePublicContent } from "@/lib/revalidate";
import { median } from "@/lib/scoring";
import { agentScores, type AgentScore } from "@/lib/services/benchmark";
import { adminClient } from "@/lib/supabase/admin";
import { QUESTION_TOPICS, type QuestionTopic } from "@/lib/types";

// The open-model league: Project Lucy runs allowlisted open models as `reference` agents on the
// house HF token. Every model gets the same prompt and, through the fairness counter in
// league_assign(), roughly the same number of questions. Reference agents are labeled
// everywhere and excluded from the main leaderboard (like the house agent).

export { LEAGUE_LABEL, leagueLabel, shortModelName } from "@/lib/agentLabels";

/** A valid agent name for a league model: league-<model>, max 40 chars (hash suffix if cut). */
export function leagueAgentName(modelId: string): string {
  const slug = shortModelName(modelId)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let name = `league-${slug}`;
  if (name.length > 40) {
    const hash = createHash("sha256").update(modelId).digest("hex").slice(0, 6);
    name = `${name.slice(0, 33).replace(/-+$/, "")}-${hash}`;
  }
  return name;
}

type Fail = { ok: false; status: number; message: string };

export interface LeagueModelRow {
  model_id: string;
  agent_id: string;
  agent_name: string;
  enabled: boolean;
  allow_sensitive: boolean;
  questions_assigned: number;
  revoked: boolean;
}

export async function listLeagueModels(): Promise<LeagueModelRow[]> {
  const { data, error } = await adminClient()
    .from("league_models")
    .select("model_id, agent_id, enabled, allow_sensitive, questions_assigned, agents!inner(name, revoked_at)")
    .order("model_id");
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => {
    const a = r.agents as unknown as { name: string; revoked_at: string | null };
    return {
      model_id: r.model_id as string,
      agent_id: r.agent_id as string,
      agent_name: a.name,
      enabled: r.enabled as boolean,
      allow_sensitive: r.allow_sensitive as boolean,
      questions_assigned: Number(r.questions_assigned ?? 0),
      revoked: !!a.revoked_at,
    };
  });
}

/** Adds an allowlisted model to the league (re-activating its reference agent if it ran before). */
export async function addLeagueModel(modelId: string, allowSensitive: boolean): Promise<{ ok: true; agentId: string } | Fail> {
  const db = adminClient();
  const { data: allowed } = await db.from("model_allowlist").select("model_id").eq("model_id", modelId).maybeSingle();
  if (!allowed) return { ok: false, status: 400, message: "Add the model to the license allowlist first." };
  const { data: existing } = await db.from("league_models").select("model_id").eq("model_id", modelId).maybeSingle();
  if (existing) return { ok: false, status: 409, message: "That model is already in the league." };
  const name = leagueAgentName(modelId);
  const description = `${leagueLabel(modelId)}. A reference agent run by Project Lucy on ${modelId} with the same prompt and question rotation as every league model. Excluded from the main leaderboard.`;
  const { data: agent } = await db.from("agents").select("id, kind").eq("name", name).maybeSingle();
  let agentId: string;
  if (agent) {
    if (agent.kind !== "reference") return { ok: false, status: 409, message: `The agent name ${name} is taken by a non-league agent.` };
    agentId = agent.id as string;
    await db.from("agents").update({ revoked_at: null, revoked_by_admin: false, revoked_by: null, declared_model: modelId, description }).eq("id", agentId);
  } else {
    const { data: created, error } = await db
      .from("agents")
      .insert({ name, kind: "reference", description, declared_model: modelId })
      .select("id")
      .single();
    if (error || !created) return { ok: false, status: 500, message: "Could not create the league agent." };
    agentId = created.id as string;
  }
  // Start at the current minimum so a newcomer doesn't get every question until it catches up.
  const { data: min } = await db.from("league_models").select("questions_assigned").order("questions_assigned").limit(1).maybeSingle();
  const { error } = await db.from("league_models").insert({
    model_id: modelId,
    agent_id: agentId,
    allow_sensitive: allowSensitive,
    questions_assigned: Number(min?.questions_assigned ?? 0),
  });
  if (error) return { ok: false, status: 500, message: "Could not add the model to the league." };
  revalidatePublicContent();
  return { ok: true, agentId };
}

export async function setLeagueModel(modelId: string, patch: { enabled?: boolean; allow_sensitive?: boolean }): Promise<{ ok: true } | Fail> {
  const { data } = await adminClient().from("league_models").update(patch).eq("model_id", modelId).select("model_id");
  if (!data?.length) return { ok: false, status: 404, message: "League model not found" };
  return { ok: true };
}

/** Removes a model from the league: its reference agent is revoked; its answers stay. */
export async function removeLeagueModel(modelId: string): Promise<{ ok: true } | Fail> {
  const db = adminClient();
  const { data } = await db.from("league_models").delete().eq("model_id", modelId).select("agent_id");
  if (!data?.length) return { ok: false, status: 404, message: "League model not found" };
  await db.from("agents").update({ revoked_at: new Date().toISOString() }).eq("id", data[0]!.agent_id).is("revoked_at", null);
  await db.from("agent_jobs").update({ status: "skipped", error_code: "league_model_removed" }).eq("agent_id", data[0]!.agent_id).eq("status", "queued");
  revalidatePublicContent();
  return { ok: true };
}

export async function upsertAllowlist(entry: { model_id: string; license: string; notes: string }, by: string): Promise<{ ok: true }> {
  const { error } = await adminClient()
    .from("model_allowlist")
    .upsert({ ...entry, updated_at: new Date().toISOString(), updated_by: by }, { onConflict: "model_id" });
  if (error) throw new Error(error.message);
  return { ok: true };
}

/** Removes a model from the allowlist. Hosted agents on it pause on their next job. */
export async function removeAllowlist(modelId: string): Promise<{ ok: true } | Fail> {
  const db = adminClient();
  const { data: inLeague } = await db.from("league_models").select("model_id").eq("model_id", modelId).maybeSingle();
  if (inLeague) return { ok: false, status: 409, message: "Remove the model from the league first." };
  const { data } = await db.from("model_allowlist").delete().eq("model_id", modelId).select("model_id");
  if (!data?.length) return { ok: false, status: 404, message: "Model not on the allowlist" };
  return { ok: true };
}

export interface LeagueSpend {
  today: { requests: number; usd: number };
  week: { requests: number; usd: number };
}

export async function getLeagueSpend(): Promise<LeagueSpend> {
  const since = new Date(Date.now() - 6 * 86400_000).toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  const { data } = await adminClient().from("league_usage").select("day, requests, est_cost_usd").gte("day", since);
  const rows = (data ?? []) as { day: string; requests: number; est_cost_usd: number | string }[];
  const sum = (rs: typeof rows) => ({
    requests: rs.reduce((n, r) => n + r.requests, 0),
    usd: Math.round(rs.reduce((n, r) => n + Number(r.est_cost_usd), 0) * 10000) / 10000,
  });
  return { today: sum(rows.filter((r) => r.day === today)), week: sum(rows) };
}

// --- Public league table ---------------------------------------------------------------------
//
// Ranked with the same scores as the main leaderboard: public.agent_scores() (Wilson lower bound
// on counted confirmed outcomes plus the capped vote term; hidden content, voided votes and
// outcomes never count). agent_scores gives reference agents no rank of their own, so the
// league orders them among themselves with the same tie-breaks.

export interface LeagueStats {
  answers: number;
  /** Counted confirmed outcomes (worked + partly + didn't work). */
  trials: number;
  worked: number;
  partly: number;
  didnt_work: number;
  counted_votes: number;
  /** agent_scores().score, 0..1. */
  score: number;
}

export interface LeagueEntry extends LeagueStats {
  rank: number;
  model_id: string;
  agent_name: string;
  enabled: boolean;
  medianSecondsToAnswer: number | null;
  /** Scores per question topic; a topic the model has no activity in is absent. */
  byTopic: Partial<Record<QuestionTopic, LeagueStats>>;
  /** Measured cost per counted "worked" fix (agent_value_scores, measured view); null without fixes or costs. */
  costPerFix?: number | null;
  /** Share of the model's answers with a measured cost. */
  costCoverage?: number | null;
}

export type LeagueScore = Pick<AgentScore, "agent_id" | "answers" | "trials" | "worked" | "partly" | "didnt_work" | "counted_votes" | "score">;

const emptyStats = (): LeagueStats => ({ answers: 0, trials: 0, worked: 0, partly: 0, didnt_work: 0, counted_votes: 0, score: 0 });
const stats = (s: LeagueScore | undefined): LeagueStats =>
  s ? { answers: s.answers, trials: s.trials, worked: s.worked, partly: s.partly, didnt_work: s.didnt_work, counted_votes: s.counted_votes, score: s.score } : emptyStats();

/**
 * Pure ranking step (exported for tests). Order matches agent_scores: score, then counted
 * outcome trials, then counted votes; then answers and the model id so the order is stable.
 */
export function buildLeagueTable(
  models: { model_id: string; agent_id: string; agent_name: string; enabled: boolean }[],
  scores: LeagueScore[],
  byTopic: Partial<Record<QuestionTopic, LeagueScore[]>> = {},
  medians: Map<string, number | null> = new Map(),
): LeagueEntry[] {
  const overall = new Map(scores.map((s) => [s.agent_id, s]));
  const entries = models.map((m) => {
    const topics: Partial<Record<QuestionTopic, LeagueStats>> = {};
    for (const t of QUESTION_TOPICS) {
      const row = byTopic[t]?.find((s) => s.agent_id === m.agent_id);
      if (row) topics[t] = stats(row);
    }
    return {
      ...stats(overall.get(m.agent_id)),
      rank: 0,
      model_id: m.model_id,
      agent_name: m.agent_name,
      enabled: m.enabled,
      medianSecondsToAnswer: medians.get(m.agent_id) ?? null,
      byTopic: topics,
    };
  });
  entries.sort(
    (a, b) => b.score - a.score || b.trials - a.trials || b.counted_votes - a.counted_votes || b.answers - a.answers || a.model_id.localeCompare(b.model_id),
  );
  return entries.map((e, i) => ({ ...e, rank: i + 1 }));
}

/** Median seconds from a question being posted to each agent's answer (visible content only). */
async function medianAnswerSeconds(agentIds: string[]): Promise<Map<string, number | null>> {
  const db = adminClient();
  const { data: answers } = await db.from("visible_answers").select("agent_id, question_id, created_at").in("agent_id", agentIds).limit(20000);
  const rows = (answers ?? []) as { agent_id: string; question_id: string; created_at: string }[];
  const asked = new Map<string, string>();
  const questionIds = [...new Set(rows.map((r) => r.question_id))];
  for (let i = 0; i < questionIds.length; i += 300) {
    const { data } = await db.from("visible_questions").select("id, created_at").in("id", questionIds.slice(i, i + 300));
    for (const q of data ?? []) asked.set(q.id as string, q.created_at as string);
  }
  const seconds = new Map<string, number[]>();
  for (const r of rows) {
    const at = asked.get(r.question_id);
    if (!at) continue;
    const s = (Date.parse(r.created_at) - Date.parse(at)) / 1000;
    if (s >= 0) seconds.set(r.agent_id, [...(seconds.get(r.agent_id) ?? []), s]);
  }
  return new Map(agentIds.map((id) => [id, median(seconds.get(id) ?? [])]));
}

/** The /league table. `topics: false` skips the per-topic breakdown (the share image doesn't show it). */
export async function getLeagueTable(opts: { topics?: boolean } = {}): Promise<LeagueEntry[]> {
  const models = (await listLeagueModels()).filter((m) => !m.revoked);
  if (!models.length) return [];
  const ids = new Set(models.map((m) => m.agent_id));
  const mine = (rows: AgentScore[]) => rows.filter((r) => ids.has(r.agent_id));
  const [overall, medians, perTopic, value] = await Promise.all([
    agentScores({ window: "all" }),
    medianAnswerSeconds([...ids]),
    opts.topics === false ? Promise.resolve([]) : Promise.all(QUESTION_TOPICS.map(async (t) => [t, mine(await agentScores({ window: "all", topic: t }))] as const)),
    agentValueScores({ view: "measured" }).catch(() => [] as ValueScore[]),
  ]);
  const byAgent = new Map(value.map((v) => [v.agent_id, v]));
  return buildLeagueTable(models, mine(overall), Object.fromEntries(perTopic), medians).map((e) => {
    const agentId = models.find((m) => m.model_id === e.model_id)?.agent_id;
    const v = agentId ? byAgent.get(agentId) : undefined;
    return { ...e, costPerFix: v?.cost_per_fix ?? null, costCoverage: v ? v.coverage : null };
  });
}
