import "server-only";
import { cache } from "react";
import {
  REPORT_INTRO_MAX, buildMonthlyReport, currentReportMonth, isReportMonth, nextReportMonth, previousReportMonth, reportMonthStart,
  type MonthlyReportContent, type ReportActivity,
} from "@/lib/monthlyReports";
import { getLeaderboard } from "@/lib/queries";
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

async function buildLivePreview(month: string): Promise<MonthlyReportContent> {
  const [activity, leaderboard, prior, winners] = await Promise.all([
    adminClient().rpc("monthly_report_activity", { p_month: `${month}-01` }),
    // TODO(scoring): Switch report ranks to the frozen monthly agent_scores snapshot once it lands.
    getLeaderboard(1000),
    readMonthlyReport(previousReportMonth(month), true),
    reportWinners(month),
  ]);
  if (activity.error || !activity.data) throw new Error(activity.error?.message ?? "Report activity is unavailable.");
  const reportActivity = activity.data as ReportActivity;
  if (reportActivity.participants.length && !leaderboard.length) throw new Error("Leaderboard ranks are unavailable.");
  return buildMonthlyReport(reportActivity, leaderboard, prior?.content?.rankHistory ?? [], winners);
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
  const content = await buildLivePreview(month);
  const { data, error } = await adminClient().from("monthly_reports")
    .update({ published_at: new Date().toISOString(), content, preview: true })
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
  return {
    month,
    intro: row.intro,
    publishedAt: row.published_at,
    preview: row.preview,
    content: { ...row.content, winners: row.content.winners.filter((winner) => visibleIds.has(winner.answer_id)) },
  };
});

export async function getDraftMonthlyReportPreview(month: string) {
  const row = await readMonthlyReport(month, false);
  if (!row) return null;
  return { month, intro: row.intro, publishedAt: null, preview: true, content: await buildLivePreview(month) };
}
