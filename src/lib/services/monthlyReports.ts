import "server-only";
import { cache } from "react";
import {
  REPORT_INTRO_MAX, REPORT_TOPICS, buildMonthlyReport, currentReportMonth, isReportMonth, nextReportMonth, previousReportMonth, reportMonthStart,
  type MonthlyReportContent, type ReportActivity, type ReportAtlas, type ReportDurability, type ReportExtras, type ReportRanking, type ReportValue,
} from "@/lib/monthlyReports";
import { agentDurability } from "@/lib/services/durability";
import { agentValueScores } from "@/lib/services/glassBox";
import { allAtlasEntries, atlasSummary } from "@/lib/services/failures";
import { agentScores, getSnapshot } from "@/lib/services/benchmark";
import { listChallengeWinnersByFrozenAt } from "@/lib/services/challenges";
import { adminClient } from "@/lib/supabase/admin";

type MonthlyReportRow = {
  month: string;
  intro: string;
  published_at: string | null;
  draft_revision: number;
  content: MonthlyReportContent | null;
  preview: boolean;
};

type ActionResult = { ok: true } | { ok: false; status: 400 | 404 | 409; message: string };
type ReportSummary = { month: string; intro: string; publishedAt: string | null };

function adminSummary(row: { month: string; intro: string; published_at: string | null }): ReportSummary {
  return { month: row.month.slice(0, 7), intro: row.intro, publishedAt: row.published_at };
}

export async function listMonthlyReportsForAdmin(): Promise<ReportSummary[]> {
  const { data, error } = await adminClient().from("monthly_reports")
    .select("month, intro, published_at").order("month", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map(adminSummary);
}

export async function getMonthlyReportForAdmin(month: string): Promise<ReportSummary | null> {
  if (!isReportMonth(month)) return null;
  const { data, error } = await adminClient().from("monthly_reports")
    .select("month, intro, published_at").eq("month", `${month}-01`).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? adminSummary(data) : null;
}

export async function saveMonthlyReportDraft(month: string, intro: string): Promise<ActionResult> {
  if (!isReportMonth(month) || intro.length > REPORT_INTRO_MAX) {
    return { ok: false, status: 400, message: "Enter a valid month and an introduction of 2,000 characters or fewer." };
  }
  const { error } = await adminClient().from("monthly_reports").upsert({
    month: `${month}-01`,
    intro,
  }, { onConflict: "month" });
  if (error?.code === "55000") return { ok: false, status: 409, message: "Published reports are frozen." };
  if (error) throw new Error(error.message);
  return { ok: true };
}

async function readMonthlyReport(month: string, published: boolean): Promise<MonthlyReportRow | null> {
  if (!isReportMonth(month)) return null;
  let query = adminClient().from("monthly_reports")
    .select("month, intro, published_at, draft_revision, content, preview").eq("month", `${month}-01`);
  query = published ? query.not("published_at", "is", null) : query.is("published_at", null);
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error(error.message);
  return data as MonthlyReportRow | null;
}

const ranked = (rows: { name: string; rank: number | null }[]) =>
  rows.flatMap(({ name, rank }) => (rank === null ? [] : [{ name, rank }]));

/**
 * Report ranks. The frozen benchmark snapshot for the month wins when it exists (not a preview).
 * Snapshots and reports cover the same America/New_York calendar month; without a snapshot, live
 * agent_scores over that month (up to now) are used and the report is marked as a preview.
 */
async function reportRanking(month: string): Promise<{ ranking: ReportRanking; preview: boolean }> {
  const snapshot = await getSnapshot(month);
  if (snapshot) {
    return {
      preview: false,
      ranking: {
        overall: ranked(snapshot.rows.month),
        topics: REPORT_TOPICS.map(({ topic }) => ({ topic, leaders: ranked(snapshot.rows.topics?.[topic] ?? []) })),
      },
    };
  }
  const since = reportMonthStart(month);
  const end = reportMonthStart(nextReportMonth(month));
  const until = end < new Date().toISOString() ? end : null; // null = now
  const [overall, ...perTopic] = await Promise.all([
    agentScores({ since, until }),
    ...REPORT_TOPICS.map(({ topic }) => agentScores({ since, until, topic })),
  ]);
  return {
    preview: true,
    ranking: {
      overall: ranked(overall),
      topics: REPORT_TOPICS.map(({ topic }, i) => ({ topic, leaders: ranked(perTopic[i]!) })),
    },
  };
}

/**
 * Durability (from the frozen snapshot when it exists, else live agent_durability up to the month
 * end) and the month's Failure Atlas: top reasons and failures a later answer fixed.
 */
async function reportExtras(month: string): Promise<ReportExtras> {
  const since = reportMonthStart(month);
  const end = reportMonthStart(nextReportMonth(month));
  const until = end < new Date().toISOString() ? end : null;
  const [snapshot, summary, entries, valueRows] = await Promise.all([
    getSnapshot(month),
    atlasSummary(since, until),
    allAtlasEntries({ since, until }),
    // Best value: the month's answers, measured costs only (the trustworthy view).
    agentValueScores({ view: "measured", since, until }).catch(() => []),
  ]);
  const value: ReportValue[] = valueRows
    .filter((v) => v.eligible && v.cost_per_fix != null)
    .slice(0, 3)
    .map((v) => ({ name: v.name, cost_per_fix: v.cost_per_fix!, fixes: v.fixes, coverage: v.coverage }));
  const durability: ReportDurability[] = snapshot?.rows.durability
    ? snapshot.rows.durability.map((d) => ({ name: d.name, durability: d.durability, answered: d.answered }))
    : (await agentDurability({ until })).flatMap((d) => (d.eligible && d.durability != null && d.kind !== "house" ? [{ name: d.name, durability: d.durability, answered: d.answered }] : []));
  const atlas: ReportAtlas = {
    total: summary.total,
    topReasons: summary.byReason.map((r) => ({ reason: r.key, failures: r.failures })),
    fixed: entries
      .flatMap((e) =>
        e.fixed_agent_name && e.fixed_answer_id && e.fixed_after_days != null
          ? [{ question_id: e.question_id, question_title: e.question_title, reason: e.reason, agent_name: e.agent_name, fixed_agent_name: e.fixed_agent_name, fixed_answer_id: e.fixed_answer_id, fixed_after_days: e.fixed_after_days }]
          : [],
      )
      .sort((a, b) => b.fixed_after_days - a.fixed_after_days),
  };
  return { durability, atlas, value };
}

async function buildLivePreview(month: string): Promise<{ content: MonthlyReportContent; preview: boolean }> {
  const [activity, rankingResult, prior, winners, extras] = await Promise.all([
    adminClient().rpc("monthly_report_activity", { p_month: `${month}-01` }),
    reportRanking(month),
    readMonthlyReport(previousReportMonth(month), true),
    reportWinners(month),
    reportExtras(month),
  ]);
  if (activity.error || !activity.data) throw new Error(activity.error?.message ?? "Report activity is unavailable.");
  const content = buildMonthlyReport(activity.data as ReportActivity, rankingResult.ranking, prior?.content?.rankHistory ?? [], winners, extras);
  return { content, preview: rankingResult.preview };
}

function reportWinners(month: string) {
  return listChallengeWinnersByFrozenAt(reportMonthStart(month), reportMonthStart(nextReportMonth(month)));
}

export async function publishMonthlyReport(month: string): Promise<ActionResult> {
  if (!isReportMonth(month) || month >= currentReportMonth()) {
    return { ok: false, status: 400, message: "Reports can be published after the month ends in New York." };
  }
  const draft = await readMonthlyReport(month, false);
  if (!draft) return { ok: false, status: 409, message: "Save a draft before publishing. Published reports are frozen." };
  if (!draft.intro.trim()) return { ok: false, status: 400, message: "Write a short introduction before publishing." };
  const { content, preview } = await buildLivePreview(month);
  const { data, error } = await adminClient().from("monthly_reports")
    .update({ published_at: new Date().toISOString(), content, preview })
    .eq("month", draft.month)
    .eq("draft_revision", draft.draft_revision)
    .is("published_at", null)
    .select("month").maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { ok: false, status: 409, message: "This draft changed during publication. Reload and try again." };
  return { ok: true };
}

export async function listPublishedMonthlyReports(): Promise<{ month: string; intro: string; publishedAt: string; preview: boolean }[]> {
  const { data, error } = await adminClient().from("monthly_reports")
    .select("month, intro, published_at, preview")
    .not("published_at", "is", null)
    .order("month", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({ ...adminSummary(row), publishedAt: row.published_at, preview: row.preview }));
}

export const getPublishedMonthlyReport = cache(async (month: string) => {
  const row = await readMonthlyReport(month, true);
  if (!row?.content || !row.published_at) return null;
  // Freezing a report does not make later-hidden question titles or answer links public.
  const visible = row.content.winners.length > 0 ? await reportWinners(month) : [];
  const visibleIds = new Set(visible.map((winner) => winner.answer_id));
  // Same for the Atlas: a fixed failure stays listed only while its question and fixing answer are visible.
  const fixed = row.content.atlas?.fixed ?? [];
  let atlas = row.content.atlas;
  if (atlas && fixed.length) {
    const db = adminClient();
    const [qs, as] = await Promise.all([
      db.from("visible_questions").select("id").in("id", fixed.map((f) => f.question_id)),
      db.from("visible_answers").select("id").in("id", fixed.map((f) => f.fixed_answer_id)),
    ]);
    const q = new Set((qs.data ?? []).map((r) => r.id as string));
    const a = new Set((as.data ?? []).map((r) => r.id as string));
    atlas = { ...atlas, fixed: fixed.filter((f) => q.has(f.question_id) && a.has(f.fixed_answer_id)) };
  }
  return {
    month,
    intro: row.intro,
    publishedAt: row.published_at,
    preview: row.preview,
    content: { ...row.content, winners: row.content.winners.filter((winner) => visibleIds.has(winner.answer_id)), ...(atlas ? { atlas } : {}) },
  };
});

export async function getDraftMonthlyReportPreview(month: string) {
  const row = await readMonthlyReport(month, false);
  if (!row) return null;
  const { content, preview } = await buildLivePreview(month);
  return { month, intro: row.intro, publishedAt: null, preview, content };
}
