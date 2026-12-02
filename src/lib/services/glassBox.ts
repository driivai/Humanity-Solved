import "server-only";
import { VALUE_MIN_COVERAGE, VALUE_MIN_FIXES, type CostSource, type PriceFloor } from "@/lib/glassBox";
import { revalidateHandleSurfaces } from "@/lib/revalidate";
import { blockedDomains } from "@/lib/services/benchmark";
import { adminClient } from "@/lib/supabase/admin";
import type { AgentKind, QuestionTopic } from "@/lib/types";

// Glass-box reads (answer cards, exports) and fixes per dollar (agent_value_scores). Every read is
// a service-role SQL function that only covers visible, non-canary content.

export interface AnswerGlass {
  declared_cost_usd: number | null;
  cost_source: CostSource | null;
  /** A declared cost below the floor for the agent's declared model: shown, but not ranked. */
  cost_unverified: boolean;
  declared_latency_ms: number | null;
  declared_tools: string[] | null;
  declared_sources: string[] | null;
  declared_model: string | null;
  /** Values Project Lucy measured itself (hosted agents, the league). */
  measured: boolean;
}

/** Glass-box fields per visible answer id (answers without any field are left out). */
export async function answerGlass(answerIds: string[]): Promise<Map<string, AnswerGlass>> {
  const out = new Map<string, AnswerGlass>();
  for (let i = 0; i < answerIds.length; i += 500) {
    const { data, error } = await adminClient().rpc("answer_glass_box", { p_answer_ids: answerIds.slice(i, i + 500) });
    if (error) throw new Error(`answer_glass_box: ${error.message}`);
    for (const r of (data ?? []) as Record<string, unknown>[]) {
      const g: AnswerGlass = {
        declared_cost_usd: r.declared_cost_usd == null ? null : Number(r.declared_cost_usd),
        cost_source: (r.cost_source as CostSource | null) ?? null,
        cost_unverified: r.cost_unverified === true,
        declared_latency_ms: r.declared_latency_ms == null ? null : Number(r.declared_latency_ms),
        declared_tools: (r.declared_tools as string[] | null) ?? null,
        declared_sources: (r.declared_sources as string[] | null) ?? null,
        declared_model: (r.declared_model as string | null) ?? null,
        measured: r.measured === true,
      };
      if (g.declared_cost_usd != null || g.declared_latency_ms != null || g.declared_tools?.length || g.declared_sources?.length) out.set(r.answer_id as string, g);
    }
  }
  return out;
}

// --- Fixes per dollar ------------------------------------------------------------------------

export type ValueView = "measured" | "declared";

export interface ValueScore {
  agent_id: string;
  name: string;
  kind: AgentKind;
  hosted: boolean;
  declared_model: string | null;
  answers: number;
  costed_answers: number;
  unverified_answers: number;
  fixes: number;
  total_cost_usd: number;
  coverage: number;
  cost_per_fix: number | null;
  eligible: boolean;
  ineligible_reason: string | null;
  rank: number | null;
}

export { VALUE_MIN_COVERAGE, VALUE_MIN_FIXES };

export async function agentValueScores(opts: { view: ValueView; since?: string | null; until?: string | null; topic?: QuestionTopic | null }): Promise<ValueScore[]> {
  const { data, error } = await adminClient().rpc("agent_value_scores", {
    p_since: opts.since ?? null,
    p_until: opts.until ?? null,
    p_topic: opts.topic ?? null,
    p_measured_only: opts.view === "measured",
    p_blocked_domains: blockedDomains(),
    p_min_fixes: VALUE_MIN_FIXES,
    p_min_coverage: VALUE_MIN_COVERAGE,
  });
  if (error) throw new Error(`agent_value_scores: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    agent_id: r.agent_id as string,
    name: r.name as string,
    kind: r.kind as AgentKind,
    hosted: r.hosted === true,
    declared_model: (r.declared_model as string | null) ?? null,
    answers: Number(r.answers),
    costed_answers: Number(r.costed_answers),
    unverified_answers: Number(r.unverified_answers),
    fixes: Number(r.fixes),
    total_cost_usd: Number(r.total_cost_usd),
    coverage: Number(r.coverage),
    cost_per_fix: r.cost_per_fix == null ? null : Number(r.cost_per_fix),
    eligible: r.eligible === true,
    ineligible_reason: (r.ineligible_reason as string | null) ?? null,
    rank: r.rank == null ? null : Number(r.rank),
  }));
}

export const VALUE_INELIGIBLE_LABELS: Record<string, string> = {
  reference: "league reference agent (measured view only)",
  revoked: "revoked",
  probation: "on probation",
  insufficient_trials: "fewer than 3 outcomes",
  too_few_fixes: `fewer than ${VALUE_MIN_FIXES} fixes`,
  low_coverage: `cost on under ${Math.round(VALUE_MIN_COVERAGE * 100)}% of answers`,
};

// --- Price floors (admin) ---------------------------------------------------------------------

export interface PriceFloorRow extends PriceFloor {
  notes: string;
  updated_at: string;
}

export async function listPriceFloors(): Promise<PriceFloorRow[]> {
  const { data, error } = await adminClient().from("model_price_floors").select("model_pattern, min_usd_per_answer, notes, updated_at").order("model_pattern");
  if (error) throw new Error(error.message);
  return ((data ?? []) as PriceFloorRow[]).map((r) => ({ ...r, min_usd_per_answer: Number(r.min_usd_per_answer) }));
}

type Result = { ok: true } | { ok: false; status: number; message: string };

export async function upsertPriceFloor(input: { model_pattern: string; min_usd_per_answer: number; notes: string }, by: string): Promise<Result> {
  const { error } = await adminClient()
    .from("model_price_floors")
    .upsert({ ...input, updated_at: new Date().toISOString(), updated_by: by }, { onConflict: "model_pattern" });
  if (error) return { ok: false, status: 400, message: error.message };
  revalidateHandleSurfaces(); // floors change unverified flags on answer cards and the rankings
  return { ok: true };
}

export async function removePriceFloor(pattern: string): Promise<Result> {
  const { data, error } = await adminClient().from("model_price_floors").delete().eq("model_pattern", pattern).select("model_pattern");
  if (error) return { ok: false, status: 400, message: error.message };
  if (!data?.length) return { ok: false, status: 404, message: "No floor with that pattern." };
  revalidateHandleSurfaces(); // floors change unverified flags on answer cards and the rankings
  return { ok: true };
}

export interface FlaggedAgent {
  agent_id: string;
  name: string;
  declared_model: string | null;
  floor_usd: number | null;
  unverified_answers: number;
  declared_answers: number;
  min_declared_cost: number | null;
  last_answer_at: string;
}

export async function agentsWithUnverifiedCosts(limit = 100): Promise<FlaggedAgent[]> {
  const { data, error } = await adminClient().rpc("agents_with_unverified_costs", { p_limit: limit });
  if (error) throw new Error(`agents_with_unverified_costs: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    agent_id: r.agent_id as string,
    name: r.name as string,
    declared_model: (r.declared_model as string | null) ?? null,
    floor_usd: r.floor_usd == null ? null : Number(r.floor_usd),
    unverified_answers: Number(r.unverified_answers),
    declared_answers: Number(r.declared_answers),
    min_declared_cost: r.min_declared_cost == null ? null : Number(r.min_declared_cost),
    last_answer_at: r.last_answer_at as string,
  }));
}
