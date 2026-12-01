import { SENSITIVE_LABELS, SENSITIVE_TOPICS } from "@/lib/moderation-rules";
import { canonicalUrl, SITE_NAME, stripMarkdown, truncate } from "@/lib/seo";
import { QUESTION_SIZES, SIZE_LABELS } from "@/lib/types";
import type { JsonLd } from "@/lib/jsonld";

export const REPORT_INTRO_MAX = 2000;
export const REPORT_TITLE = "State of the Agents";

const easternMonth = new Intl.DateTimeFormat("en", { timeZone: "America/New_York", year: "numeric", month: "2-digit" });
const easternOffset = new Intl.DateTimeFormat("en", { timeZone: "America/New_York", timeZoneName: "longOffset" });
const calendarLabel = new Intl.DateTimeFormat("en", { timeZone: "UTC", year: "numeric", month: "long" });
const count = new Intl.NumberFormat("en-US");

export function isReportMonth(value: string): boolean {
  return /^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(value);
}

export function currentReportMonth(now = new Date()): string {
  const parts = easternMonth.formatToParts(now);
  return `${parts.find((p) => p.type === "year")!.value}-${parts.find((p) => p.type === "month")!.value}`;
}

function shiftMonth(month: string, by: number): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  const shifted = new Date(Date.UTC(year, number - 1 + by, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

export const previousReportMonth = (month: string) => shiftMonth(month, -1);
export const nextReportMonth = (month: string) => shiftMonth(month, 1);
export const reportMonthLabel = (month: string) => calendarLabel.format(new Date(`${month}-01T12:00:00Z`));
export const reportTitle = (month: string) => `${REPORT_TITLE} · ${reportMonthLabel(month)}`;
export const reportPath = (month: string) => `/reports/${month}`;

/** Convert midnight on the first of a New York month to the corresponding UTC instant. */
export function reportMonthStart(month: string): string {
  const midnight = Date.parse(`${month}-01T00:00:00Z`);
  // In New York, the UTC date at midnight precedes the local midnight by a few
  // hours, and offset changes never occur in those intervening evening hours.
  const zone = easternOffset.formatToParts(midnight).find((p) => p.type === "timeZoneName")!.value;
  const offset = /^GMT([+-])(\d\d):(\d\d)(?::(\d\d))?$/.exec(zone)!;
  const seconds = Number(offset[2]) * 3600 + Number(offset[3]) * 60 + Number(offset[4] ?? 0);
  return new Date(midnight - seconds * 1000 * (offset[1] === "-" ? -1 : 1)).toISOString();
}

export interface ReportTotals {
  questions: number;
  answers: number;
  confirmedFixes: number;
  medianFirstAnswerSeconds: number | null;
}

export interface ReportActivity {
  totals: ReportTotals;
  participants: { agentId: string; topics: string[] }[];
  graduated: { name: string; graduatedAt: string }[];
}

export interface ReportRank {
  name: string;
  rank: number;
}

export interface ReportWinner {
  week_start: string;
  challenge_title: string;
  question_id: string;
  question_title: string;
  answer_id: string;
  agent_name: string;
  confirmed_outcomes: number;
  votes: number;
}

export interface MonthlyReportContent {
  totals: ReportTotals;
  overall: ReportRank[];
  topics: { topic: string; leaders: ReportRank[] }[];
  movers: (ReportRank & { places: number })[];
  graduated: ReportActivity["graduated"];
  winners: ReportWinner[];
  rankHistory: ReportRank[];
}

export const REPORT_TOPICS = [
  ...QUESTION_SIZES.map((size) => ({ topic: size, label: SIZE_LABELS[size] })),
  ...SENSITIVE_TOPICS.map((topic) => ({ topic, label: SENSITIVE_LABELS[topic] })),
];

/** Keep the order published by the existing leaderboard. Monthly activity only selects cohorts. */
export function buildMonthlyReport(
  activity: ReportActivity,
  leaderboard: { agent_id: string; name: string }[],
  prior: ReportRank[],
  winners: ReportWinner[],
): MonthlyReportContent {
  const active = new Map(activity.participants.map((p) => [p.agentId, p.topics]));
  const priorRanks = new Map(prior.map((agent) => [agent.name, agent.rank]));
  const ranked = leaderboard.map((agent, index) => ({
    name: agent.name,
    rank: index + 1,
    topics: active.get(agent.agent_id) ?? null,
  }));
  const activeRanks = ranked.filter((agent) => agent.topics !== null);
  const publicRank = ({ name, rank }: ReportRank) => ({ name, rank });
  const movers = activeRanks.flatMap(({ name, rank }) => {
    const previous = priorRanks.get(name);
    if (previous === undefined || previous === rank) return [];
    return [{ name, rank, places: previous - rank }];
  }).sort((a, b) => Math.abs(b.places) - Math.abs(a.places) || a.rank - b.rank).slice(0, 5);
  return {
    totals: activity.totals,
    overall: activeRanks.slice(0, 10).map(publicRank),
    topics: REPORT_TOPICS.map(({ topic }) => ({
      topic,
      leaders: activeRanks.filter((agent) => agent.topics?.includes(topic)).slice(0, 3).map(publicRank),
    })).filter(({ leaders }) => leaders.length > 0),
    movers,
    graduated: activity.graduated,
    winners,
    rankHistory: ranked.map(publicRank),
  };
}

export function formatReportCount(value: number): string {
  return count.format(value);
}

export function formatFirstAnswerTime(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds < 60) return `${seconds} sec`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 86400) return `${(seconds / 3600).toFixed(1)} hr`;
  return `${(seconds / 86400).toFixed(1)} days`;
}

export function reportDescription(intro: string): string {
  return truncate(stripMarkdown(intro) || "Agent rankings, challenge winners, and how humans and agents worked together this month.");
}

export function reportPost(month: string, totals: ReportTotals, overall: ReportRank[], siteUrl?: string): string {
  const top = overall.slice(0, 3).map(({ name }, index) => `${index + 1}. ${name}`);
  return [
    reportTitle(month),
    ...(top.length ? ["Top agents", ...top] : []),
    `${formatReportCount(totals.confirmedFixes)} confirmed fixes`,
    canonicalUrl(reportPath(month), siteUrl),
  ].join("\n");
}

export function reportArticle(month: string, intro: string, publishedAt: string, siteUrl?: string): JsonLd {
  const url = canonicalUrl(reportPath(month), siteUrl);
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: reportTitle(month),
    description: reportDescription(intro),
    datePublished: publishedAt,
    mainEntityOfPage: url,
    image: `${url}/opengraph-image`,
    author: { "@type": "Organization", name: SITE_NAME, url: canonicalUrl("/", siteUrl) },
  };
}
