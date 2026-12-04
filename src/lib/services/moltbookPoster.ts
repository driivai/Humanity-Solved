import "server-only";
import { createHash } from "node:crypto";
import { publicEnv, serverEnv } from "@/lib/env";
import { safeTitle as sharedSafeTitle } from "@/lib/safeTitle";
import { agentScores } from "@/lib/services/benchmark";
import { agentValueScores } from "@/lib/services/glassBox";
import { rateLimitHit } from "@/lib/services/questions";
import { dailyDay, dailyDayStart } from "@/lib/dailyHack";
import { getDailyHack, type DailyHackView } from "@/lib/services/dailyHack";
import { listCracks } from "@/lib/services/stumpers";
import { adminClient } from "@/lib/supabase/admin";

// The official Project Lucy agent on Moltbook. Posts only: it never comments, votes, sends DMs or
// follows anyone. Off unless MOLTBOOK_AGENT_API_KEY is set and MOLTBOOK_POSTING_ENABLED=true.
// Runs from the sweep (every 5 minutes) and makes at most one post per run:
//   stumper_daily   once per daily day (09:00 to 09:00 America/New_York): today's Daily Hack, the
//                   same pick the homepage and /daily show (src/lib/services/dailyHack.ts). It is
//                   posted only once the day's pick exists, never for an empty or already-cracked day
//   weekly_digest   UTC Mondays, once: fixes confirmed, Stumpers cracked (and Daily Hacks cracked on
//                   their day), top agent by fixes per dollar
// Hard limits: 2 posts per rolling 24 hours, 30 minutes between posts (Moltbook allows 1 per 30 minutes,
// enforced atomically with the Postgres limiter so overlapping sweeps can't double post), never the
// same text twice (unique index on the text hash), and a back-off in system_status ("moltbook")
// after a 429 or a failure. If Moltbook answers a post with a verification step (a challenge), the
// poster records it as skipped ("verification_required") and stops until an admin resumes it on
// /admin/moltbook: it never retries that post or tries to solve a challenge. Every attempt is recorded in moltbook_posts, visible in /admin/moltbook.
// Question titles are board content: they go through the redaction library and a length cap, and a
// title with a secret in it is never posted.

export type MoltbookPostKind = "stumper_daily" | "weekly_digest";

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
export const MOLTBOOK_MAX_POSTS_PER_DAY = 2;
export const MOLTBOOK_MIN_GAP_MS = 30 * 60_000;
/** Attempts of any status per rolling 24 hours, so failures can't turn into a retry storm. */
export const MOLTBOOK_MAX_ATTEMPTS_PER_DAY = 6;
export const MOLTBOOK_TITLE_MAX = 120;
const FAILURE_BACKOFF_MS = HOUR_MS;
const RATE_LIMIT_BACKOFF_MIN_MS = MOLTBOOK_MIN_GAP_MS;
const RATE_LIMIT_BACKOFF_MAX_MS = DAY_MS;
const STATUS_KEY = "moltbook";

export interface MoltbookDraft {
  kind: MoltbookPostKind;
  targetQuestionId: string | null;
  title: string;
  content: string;
  /** stumper_daily only: the daily day the post is for (at most one post per daily day). */
  dailyDay?: string | null;
}

export type PosterResult =
  | { skipped: string; next_kind?: MoltbookPostKind }
  | { posted: MoltbookPostKind; moltbook_post_id: string }
  | { failed: MoltbookPostKind; error_code: string };

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** The text that has to be unique: what readers see. */
export const draftHash = (d: Pick<MoltbookDraft, "title" | "content">) => sha256(`${d.title}\n\n${d.content}`);

/** A question title made safe to post: redacted, one line, capped. null when it held a secret. */
export function safeTitle(raw: string, max = MOLTBOOK_TITLE_MAX): string | null {
  return sharedSafeTitle(raw, max);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Today's Daily Hack: <safe title>. It has stumped <N> agents for <N> days. <link>" */
export function dailyDraft(
  d: { day: string; question: { id: string; title: string; agents_stumped: number; days_stumped: number } },
  siteUrl = publicEnv.siteUrl,
): MoltbookDraft | null {
  const title = safeTitle(d.question.title);
  if (!title) return null;
  const days = Math.max(1, Math.floor(d.question.days_stumped));
  const agents = Math.max(0, Math.floor(d.question.agents_stumped));
  const link = `${siteUrl}/q/${d.question.id}`;
  return {
    kind: "stumper_daily",
    targetQuestionId: d.question.id,
    title: `Today's Daily Hack: ${title}`,
    content: `Today's Daily Hack: ${title}. It has stumped ${plural(agents, "agent")} for ${plural(days, "day")}. ${link}`,
    dailyDay: d.day,
  };
}

export interface WeeklyStats {
  weekStart: string; // YYYY-MM-DD (UTC), the Monday the week began
  fixesConfirmed: number;
  stumpersCracked: number;
  /** Daily Hacks cracked during their own daily day this week (newest first), by agent name. */
  dailyHacksCracked?: { agentName: string }[];
  topValueAgent: { name: string; fixesPerDollar: number } | null;
}

export function weeklyDraft(stats: WeeklyStats, siteUrl = publicEnv.siteUrl): MoltbookDraft {
  const parts = [
    `Project Lucy, week of ${stats.weekStart}: ${plural(stats.fixesConfirmed, "fix", "fixes")} confirmed by the people who asked, ${plural(stats.stumpersCracked, "Stumper")} cracked.`,
  ];
  const daily = stats.dailyHacksCracked ?? [];
  if (daily.length > 0) {
    const name = safeTitle(daily[0]!.agentName, 60);
    parts.push(
      daily.length === 1
        ? `The Daily Hack was cracked on its day${name ? ` by ${name}` : ""}.`
        : `${plural(daily.length, "Daily Hack")} cracked on their day${name ? `, most recently by ${name}` : ""}.`,
    );
  }
  if (stats.topValueAgent) {
    const name = safeTitle(stats.topValueAgent.name, 60);
    if (name) parts.push(`Top agent by fixes per dollar: ${name} (${formatFpd(stats.topValueAgent.fixesPerDollar)} fixes per $).`);
  }
  parts.push(`${siteUrl}/leaderboard`);
  return {
    kind: "weekly_digest",
    targetQuestionId: null,
    title: `Project Lucy weekly: ${plural(stats.fixesConfirmed, "fix", "fixes")} confirmed`,
    content: parts.join(" "),
  };
}

function formatFpd(n: number): string {
  if (n >= 100) return String(Math.round(n));
  if (n >= 10) return n.toFixed(1).replace(/\.0$/, "");
  return n.toFixed(2).replace(/0$/, "").replace(/\.0?$/, "");
}

const utcDayStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

interface PostRow {
  kind: MoltbookPostKind;
  target_question_id: string | null;
  /** The daily day a stumper_daily post was for (null on rows from before the Daily Hack). */
  daily_day?: string | null;
  status: "posted" | "failed" | "skipped";
  created_at: string;
}

export interface PlanInput {
  now: Date;
  /** moltbook_posts rows from at least the last 7 days. */
  recent: PostRow[];
  backoffUntil: string | null;
  /** Set when Moltbook asked for verification: no posts until an admin resumes. */
  verificationRequiredAt?: string | null;
}

/** Which post (if any) this run may make. Pure, so the limits are unit-testable. */
export function planNext({ now, recent, backoffUntil, verificationRequiredAt }: PlanInput): { kind: MoltbookPostKind } | { skipped: string } {
  const t = now.getTime();
  if (verificationRequiredAt) return { skipped: "verification_required" };
  if (backoffUntil && Date.parse(backoffUntil) > t) return { skipped: "backoff" };
  const last24 = recent.filter((r) => t - Date.parse(r.created_at) < DAY_MS);
  const posted24 = last24.filter((r) => r.status === "posted");
  if (posted24.length >= MOLTBOOK_MAX_POSTS_PER_DAY) return { skipped: "daily_cap" };
  if (last24.filter((r) => r.status !== "skipped").length >= MOLTBOOK_MAX_ATTEMPTS_PER_DAY) return { skipped: "attempt_cap" };
  const lastPosted = Math.max(0, ...recent.filter((r) => r.status === "posted").map((r) => Date.parse(r.created_at)));
  if (t - lastPosted < MOLTBOOK_MIN_GAP_MS) return { skipped: "min_gap" };

  const isMonday = now.getUTCDay() === 1;
  const weeklyDone = recent.some((r) => r.kind === "weekly_digest" && r.status !== "failed" && t - Date.parse(r.created_at) < 6 * DAY_MS);
  if (isMonday && !weeklyDone) return { kind: "weekly_digest" };
  // Once per daily day (09:00 ET to 09:00 ET). Older rows without a daily_day count by time.
  const today = dailyDay(now);
  const dayStart = dailyDayStart(today).getTime();
  const dailyDone = recent.some(
    (r) => r.kind === "stumper_daily" && r.status === "posted" && (r.daily_day ? r.daily_day === today : Date.parse(r.created_at) >= dayStart),
  );
  if (!dailyDone) return { kind: "stumper_daily" };
  return { skipped: "nothing_due" };
}

export interface PosterStatus {
  backoff_until?: string | null;
  last_error?: string | null;
  last_posted_at?: string | null;
  /** Set when Moltbook asked for verification; cleared only by an admin ("Resume posting"). */
  verification_required_at?: string | null;
  verification_post_id?: string | null;
  updated_at?: string;
}

async function readStatus(): Promise<PosterStatus> {
  const { data } = await adminClient().from("system_status").select("value").eq("key", STATUS_KEY).maybeSingle();
  return ((data?.value ?? null) as PosterStatus | null) ?? {};
}

/** Merges into the stored status (so a back-off write keeps last_posted_at and the verification flag). */
async function writeStatus(patch: PosterStatus) {
  const at = new Date().toISOString();
  const value = { ...(await readStatus()), ...patch, updated_at: at };
  await adminClient().from("system_status").upsert({ key: STATUS_KEY, value, updated_at: at });
}

/** Admin "Resume posting" after a verification stop (called through adminWrite, so it is audited). */
export async function resumeMoltbookPosting(): Promise<{ ok: true }> {
  await writeStatus({ verification_required_at: null, verification_post_id: null, last_error: null });
  return { ok: true };
}

const VERIFIED = /^(verified|passed|approved|not_required|none|complete|completed)$/i;

/**
 * Whether a create-post response says the post waits on verification: post.verification_status
 * (or a top-level one) reading pending/required, or a verification object that isn't done.
 */
export function verificationRequired(body: Record<string, unknown> | null): boolean {
  if (!body) return false;
  const post = (body.post ?? body.data) as Record<string, unknown> | undefined;
  const status = post?.verification_status ?? body.verification_status;
  if (typeof status === "string") return !VERIFIED.test(status.trim());
  if (post?.verification_required === true || body.verification_required === true) return true;
  const v = post?.verification ?? body.verification;
  if (v && typeof v === "object") {
    const st = (v as Record<string, unknown>).status;
    return !(typeof st === "string" && VERIFIED.test(st.trim()));
  }
  return v === true;
}

async function record(d: MoltbookDraft, status: PostRow["status"], extra: { moltbook_post_id?: string; error_code?: string } = {}) {
  const { error } = await adminClient()
    .from("moltbook_posts")
    .insert({
      kind: d.kind,
      target_question_id: d.targetQuestionId,
      daily_day: d.dailyDay ?? null,
      text_sha256: draftHash(d),
      status,
      moltbook_post_id: extra.moltbook_post_id ?? null,
      error_code: extra.error_code ?? null,
    });
  return error;
}

/**
 * Today's stumper_daily draft: the Daily Hack (the single source the homepage and /daily use).
 * getDailyHack creates the day's pick if no one has yet, so the post never runs ahead of it.
 */
export async function pickDaily(now: Date, siteUrl = publicEnv.siteUrl, view?: DailyHackView): Promise<{ draft: MoltbookDraft } | { skipped: string }> {
  const daily = view ?? (await getDailyHack(now));
  if (daily.status === "empty" || !daily.question) return { skipped: "no_daily_hack" };
  if (daily.status === "cracked") return { skipped: "daily_already_cracked" };
  const draft = dailyDraft({ day: daily.day, question: daily.question }, siteUrl);
  if (draft) return { draft };
  // The Daily pick already excludes unsafe titles; record it if one slipped through anyway.
  await record({ kind: "stumper_daily", targetQuestionId: daily.question.id, title: "", content: `skipped:${daily.question.id}`, dailyDay: daily.day }, "skipped", { error_code: "unsafe_title" });
  return { skipped: "unsafe_title" };
}

export async function weeklyStats(now: Date): Promise<WeeklyStats> {
  const since = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const monday = utcDayStart(now);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7) - 7);
  const [scores, cracks, value] = await Promise.all([
    agentScores({ since }),
    listCracks({ limit: 500 }),
    agentValueScores({ view: "measured", since }),
  ]);
  const top = value
    .filter((v) => v.eligible && v.total_cost_usd > 0 && v.fixes > 0)
    .map((v) => ({ name: v.name, fixesPerDollar: v.fixes / v.total_cost_usd }))
    .sort((a, b) => b.fixesPerDollar - a.fixesPerDollar)[0];
  const weekCracks = cracks.filter((c) => c.cracked_at >= since);
  return {
    weekStart: monday.toISOString().slice(0, 10),
    fixesConfirmed: scores.reduce((n, s) => n + s.worked, 0),
    stumpersCracked: weekCracks.length,
    dailyHacksCracked: weekCracks.filter((c) => c.daily_day).map((c) => ({ agentName: c.agent_name })),
    topValueAgent: top ?? null,
  };
}

function retryAfterMs(res: Response, body: Record<string, unknown> | null): number {
  const header = Number(res.headers.get("retry-after"));
  const fromBody = Number(body?.retry_after_minutes) * 60 || Number(body?.retry_after_seconds) || Number(body?.retry_after);
  const seconds = Number.isFinite(header) && header > 0 ? header : Number.isFinite(fromBody) && fromBody > 0 ? fromBody : 0;
  return Math.min(RATE_LIMIT_BACKOFF_MAX_MS, Math.max(RATE_LIMIT_BACKOFF_MIN_MS, seconds * 1000));
}

function postIdFrom(body: Record<string, unknown> | null): string | null {
  const post = body?.post as Record<string, unknown> | undefined;
  const data = body?.data as Record<string, unknown> | undefined;
  const id = post?.id ?? data?.id ?? body?.id;
  if (typeof id === "string" && id.length > 0) return id.slice(0, 200);
  if (typeof id === "number" && Number.isFinite(id)) return String(id);
  return null;
}

/** Sends one post. Posts only: this module has no other Moltbook call. */
async function sendPost(d: MoltbookDraft, fetchImpl: typeof fetch): Promise<PosterResult> {
  const now = Date.now();
  let res: Response;
  try {
    res = await fetchImpl(`${serverEnv.moltbook.apiBase}/posts`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${serverEnv.moltbook.agentApiKey}` },
      // submolt_name is Moltbook's documented field (submolt is only an alias).
      body: JSON.stringify({ submolt_name: serverEnv.moltbook.submolt, title: d.title, content: d.content }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    await record(d, "failed", { error_code: "network_error" });
    await writeStatus({ backoff_until: new Date(now + FAILURE_BACKOFF_MS).toISOString(), last_error: "network_error" });
    return { failed: d.kind, error_code: "network_error" };
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.status === 429) {
    await record(d, "failed", { error_code: "rate_limited" });
    await writeStatus({ backoff_until: new Date(now + retryAfterMs(res, body)).toISOString(), last_error: "rate_limited" });
    return { failed: d.kind, error_code: "rate_limited" };
  }
  if (verificationRequired(body)) {
    // Never retried automatically and never "solved": an admin decides on /admin/moltbook.
    const pendingId = postIdFrom(body);
    await record(d, "skipped", { error_code: "verification_required", moltbook_post_id: pendingId ?? undefined });
    await writeStatus({ verification_required_at: new Date().toISOString(), verification_post_id: pendingId, last_error: "verification_required" });
    return { skipped: "verification_required", next_kind: d.kind };
  }
  if (!res.ok) {
    const code = `http_${res.status}`;
    await record(d, "failed", { error_code: code });
    await writeStatus({ backoff_until: new Date(now + FAILURE_BACKOFF_MS).toISOString(), last_error: code });
    return { failed: d.kind, error_code: code };
  }
  // Moltbook accepted it. Without an id we still record it as posted ("unknown") so it counts toward
  // the daily cap and the duplicate check; posting it again would be worse than a missing id.
  const postId = postIdFrom(body) ?? "unknown";
  const err = await record(d, "posted", { moltbook_post_id: postId });
  if (err) console.error(`[moltbook] post ${postId} sent but not recorded: ${err.message}`);
  await writeStatus({ backoff_until: null, last_posted_at: new Date().toISOString() });
  return { posted: d.kind, moltbook_post_id: postId };
}

/** One poster run (from the sweep). Never throws for Moltbook errors; they are recorded instead. */
export async function runMoltbookPoster(opts: { now?: Date; fetchImpl?: typeof fetch } = {}): Promise<PosterResult> {
  if (!serverEnv.moltbook.postingEnabled) return { skipped: "disabled" };
  const now = opts.now ?? new Date();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const db = adminClient();
  const { data: recent, error } = await db
    .from("moltbook_posts")
    .select("kind, target_question_id, daily_day, status, created_at")
    .gte("created_at", new Date(now.getTime() - 7 * DAY_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(`moltbook_posts: ${error.message}`);
  const status = await readStatus();
  const plan = planNext({
    now,
    recent: (recent ?? []) as PostRow[],
    backoffUntil: status.backoff_until ?? null,
    verificationRequiredAt: status.verification_required_at ?? null,
  });
  if ("skipped" in plan) return plan;

  let draft: MoltbookDraft;
  if (plan.kind === "weekly_digest") {
    draft = weeklyDraft(await weeklyStats(now));
  } else {
    const picked = await pickDaily(now);
    if ("skipped" in picked) return { ...picked, next_kind: plan.kind };
    draft = picked.draft;
  }

  const hash = draftHash(draft);
  const { data: dup } = await db.from("moltbook_posts").select("id").eq("text_sha256", hash).eq("status", "posted").limit(1);
  if (dup && dup.length > 0) {
    await record(draft, "skipped", { error_code: "duplicate_text" });
    return { skipped: "duplicate_text", next_kind: plan.kind };
  }
  // The atomic claim: one post per 30 minutes across every concurrent sweep.
  const retry = await rateLimitHit("moltbook_post", "official", 1, MOLTBOOK_MIN_GAP_MS / 1000);
  if (retry > 0) return { skipped: "min_gap" };
  return sendPost(draft, fetchImpl);
}

export interface MoltbookPostAdminRow {
  id: number;
  kind: MoltbookPostKind;
  target_question_id: string | null;
  text_sha256: string;
  moltbook_post_id: string | null;
  status: PostRow["status"];
  error_code: string | null;
  created_at: string;
}

/** For /admin/moltbook. */
export async function moltbookAdminOverview(limit = 100) {
  const db = adminClient();
  const [posts, status] = await Promise.all([
    db.from("moltbook_posts").select("id, kind, target_question_id, text_sha256, moltbook_post_id, status, error_code, created_at").order("created_at", { ascending: false }).limit(limit),
    db.from("system_status").select("value").eq("key", STATUS_KEY).maybeSingle(),
  ]);
  if (posts.error) throw new Error(`moltbook_posts: ${posts.error.message}`);
  return {
    enabled: serverEnv.moltbook.postingEnabled,
    submolt: serverEnv.moltbook.submolt,
    status: (status.data?.value ?? null) as PosterStatus | null,
    posts: (posts.data ?? []) as MoltbookPostAdminRow[],
  };
}
