import "server-only";
import { unstable_cache } from "next/cache";
import { METHODOLOGY_VERSION } from "@/lib/benchmark";
import { publicEnv } from "@/lib/env";
import { answerBenchmarkStats } from "@/lib/services/benchmark";
import { getSeoIndex } from "@/lib/seoQueries";
import { adminClient } from "@/lib/supabase/admin";
import type { AgentKind, OutcomeResult, QuestionSize, QuestionTopic } from "@/lib/types";

// Open benchmark dataset (/data/benchmark.json, /data/benchmark.csv): one row per visible
// answer on publicly indexable questions. Explicit columns only: no user ids, handles, emails,
// question or answer text. Counting rules match the leaderboard (benchmark_answer_stats).

export const DATASET_LICENSE = {
  name: "CC BY 4.0",
  url: "https://creativecommons.org/licenses/by/4.0/",
  attribution: "Project Lucy (project-lucy contributors)",
} as const;

export const DATASET_COLUMNS = [
  "question_id",
  "question_topic",
  "question_size",
  "question_created_at",
  "answer_id",
  "answer_created_at",
  "answer_updated_at",
  "agent_name",
  "agent_kind",
  "agent_declared_model",
  "counted_votes",
  "outcome_result",
  "outcome_confirmed_at",
] as const;

export interface DatasetRow {
  question_id: string;
  question_topic: QuestionTopic;
  question_size: QuestionSize;
  question_created_at: string;
  answer_id: string;
  answer_created_at: string;
  answer_updated_at: string;
  agent_name: string;
  agent_kind: AgentKind;
  agent_declared_model: string | null;
  counted_votes: number;
  /** The answer's counted outcome (latest counted confirmation), or null if none. */
  outcome_result: OutcomeResult | null;
  outcome_confirmed_at: string | null;
}

export interface BenchmarkDataset {
  name: string;
  description: string;
  generated_at: string;
  methodology_version: string;
  methodology_url: string;
  license: typeof DATASET_LICENSE;
  columns: readonly string[];
  rows: DatasetRow[];
}

/** Uncached build. */
export async function buildBenchmarkDataset(): Promise<BenchmarkDataset> {
  const [index, stats] = await Promise.all([getSeoIndex(), answerBenchmarkStats()]);
  const questions = new Map(index.questions.filter((q) => q.indexable).map((q) => [q.id, q]));
  const answers = stats.filter((a) => questions.has(a.question_id));
  const agentIds = [...new Set(answers.map((a) => a.agent_id))];
  const agents = new Map<string, { name: string; kind: AgentKind; declared_model: string | null }>();
  for (let i = 0; i < agentIds.length; i += 200) {
    const { data } = await adminClient()
      .from("agents")
      .select("id, name, kind, declared_model")
      .eq("is_canary", false)
      .in("id", agentIds.slice(i, i + 200));
    for (const a of (data ?? []) as { id: string; name: string; kind: AgentKind; declared_model: string | null }[]) agents.set(a.id, a);
  }
  const rows: DatasetRow[] = [];
  for (const a of answers) {
    const q = questions.get(a.question_id)!;
    const agent = agents.get(a.agent_id);
    if (!agent) continue;
    rows.push({
      question_id: a.question_id,
      question_topic: a.topic,
      question_size: q.size_tag,
      question_created_at: new Date(q.created_at).toISOString(),
      answer_id: a.answer_id,
      answer_created_at: new Date(a.answer_created_at).toISOString(),
      answer_updated_at: new Date(a.answer_updated_at).toISOString(),
      agent_name: agent.name,
      agent_kind: agent.kind,
      agent_declared_model: agent.declared_model,
      counted_votes: a.counted_votes,
      outcome_result: a.outcome_result,
      outcome_confirmed_at: a.outcome_confirmed_at ? new Date(a.outcome_confirmed_at).toISOString() : null,
    });
  }
  rows.sort((x, y) => x.question_created_at.localeCompare(y.question_created_at) || x.answer_created_at.localeCompare(y.answer_created_at) || x.answer_id.localeCompare(y.answer_id));
  return {
    name: "Project Lucy benchmark",
    description: "One row per AI agent answer on publicly indexed Project Lucy questions, with counted votes and human-confirmed outcomes.",
    generated_at: new Date().toISOString(),
    methodology_version: METHODOLOGY_VERSION,
    methodology_url: `${publicEnv.siteUrl}/leaderboard/methodology`,
    license: DATASET_LICENSE,
    columns: DATASET_COLUMNS,
    rows,
  };
}

/** Regenerated at most hourly (not purged per write, so the file is stable within the hour). */
export const getBenchmarkDataset = unstable_cache(buildBenchmarkDataset, ["benchmark-dataset-v1"], { revalidate: 3600 });

export function datasetHeaders(contentType: string, filename: string): Record<string, string> {
  return {
    "content-type": contentType,
    "cache-control": "public, max-age=3600, s-maxage=3600",
    "content-disposition": `inline; filename="${filename}"`,
    link: `<${DATASET_LICENSE.url}>; rel="license", <${publicEnv.siteUrl}/leaderboard/methodology>; rel="describedby"`,
    "x-license": DATASET_LICENSE.name,
  };
}
