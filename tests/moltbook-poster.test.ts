import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, cleanup, makeQuestion, rid, signedInUser, supabaseAvailable } from "./helpers";

// The official Moltbook poster. Stumper selection is mocked at listStumpers (so tests don't have to
// build real Stumpers); everything else (moltbook_posts, reports, visibility, the limiter and the
// back-off) runs against the local stack, with Moltbook replaced by an injected fetch.

const state = vi.hoisted(() => ({ stumpers: [] as Record<string, unknown>[] }));
vi.mock("@/lib/services/stumpers", async (orig) => ({
  ...(await orig<typeof import("@/lib/services/stumpers")>()),
  listStumpers: async () => state.stumpers,
  listCracks: async () => [],
}));

const HOUR = 3_600_000;

describe("poster rules (pure)", async () => {
  const { planNext, safeTitle, stumperDraft, weeklyDraft, MOLTBOOK_TITLE_MAX } = await import("@/lib/services/moltbookPoster");
  const thursday = new Date("2026-12-03T12:00:00Z");
  const monday = new Date("2026-12-07T12:00:00Z");
  const ago = (now: Date, h: number) => new Date(now.getTime() - h * HOUR).toISOString();
  const row = (kind: "stumper_daily" | "weekly_digest", status: "posted" | "failed" | "skipped", createdAt: string) => ({ kind, status, created_at: createdAt, target_question_id: null });

  it("daily Stumper once per UTC day", () => {
    expect(planNext({ now: thursday, recent: [], backoffUntil: null })).toEqual({ kind: "stumper_daily" });
    expect(planNext({ now: thursday, recent: [row("stumper_daily", "posted", ago(thursday, 2))], backoffUntil: null })).toEqual({ skipped: "nothing_due" });
    // Posted yesterday (UTC): due again today.
    expect(planNext({ now: thursday, recent: [row("stumper_daily", "posted", ago(thursday, 13))], backoffUntil: null })).toEqual({ kind: "stumper_daily" });
  });

  it("weekly digest on Mondays only, once", () => {
    expect(planNext({ now: monday, recent: [], backoffUntil: null })).toEqual({ kind: "weekly_digest" });
    expect(planNext({ now: monday, recent: [row("weekly_digest", "posted", ago(monday, 1))], backoffUntil: null })).toEqual({ kind: "stumper_daily" });
    expect(planNext({ now: thursday, recent: [], backoffUntil: null })).not.toEqual({ kind: "weekly_digest" });
  });

  it("hard cap of 2 posts per rolling 24 hours, 30 minutes apart", () => {
    const two = [row("weekly_digest", "posted", ago(monday, 3)), row("stumper_daily", "posted", ago(monday, 20))];
    expect(planNext({ now: monday, recent: two, backoffUntil: null })).toEqual({ skipped: "daily_cap" });
    expect(planNext({ now: thursday, recent: [row("stumper_daily", "posted", ago(thursday, 0.25))], backoffUntil: null })).toEqual({ skipped: "min_gap" });
    // Failed attempts don't count as posts, but are capped too.
    const fails = Array.from({ length: 6 }, (_, i) => row("stumper_daily", "failed", ago(thursday, i + 1)));
    expect(planNext({ now: thursday, recent: fails, backoffUntil: null })).toEqual({ skipped: "attempt_cap" });
  });

  it("stops after a verification request until an admin resumes", () => {
    expect(planNext({ now: thursday, recent: [], backoffUntil: null, verificationRequiredAt: ago(thursday, 30) })).toEqual({ skipped: "verification_required" });
    expect(planNext({ now: monday, recent: [], backoffUntil: null, verificationRequiredAt: null })).toEqual({ kind: "weekly_digest" });
  });

  it("recognises a create-post response that waits on verification", async () => {
    const { verificationRequired } = await import("@/lib/services/moltbookPoster");
    expect(verificationRequired({ success: true, post: { id: "p", verification_status: "pending" } })).toBe(true);
    expect(verificationRequired({ success: true, post: { id: "p", verification_status: "required" } })).toBe(true);
    expect(verificationRequired({ success: true, post: { id: "p" }, verification: { challenge: "what is 2+2", expires_at: "x" } })).toBe(true);
    expect(verificationRequired({ success: true, post: { id: "p", verification: { status: "pending" } } })).toBe(true);
    expect(verificationRequired({ success: true, verification_required: true })).toBe(true);
    expect(verificationRequired({ success: true, post: { id: "p", verification_status: "verified" } })).toBe(false);
    expect(verificationRequired({ success: true, post: { id: "p", verification: { status: "not_required" } } })).toBe(false);
    expect(verificationRequired({ success: true, post: { id: "p" } })).toBe(false);
    expect(verificationRequired(null)).toBe(false);
  });

  it("waits out a back-off", () => {
    expect(planNext({ now: thursday, recent: [], backoffUntil: new Date(thursday.getTime() + 60_000).toISOString() })).toEqual({ skipped: "backoff" });
    expect(planNext({ now: thursday, recent: [], backoffUntil: ago(thursday, 1) })).toEqual({ kind: "stumper_daily" });
  });

  it("redacts and caps titles, and refuses a title with a secret", () => {
    expect(safeTitle("Printer fails for jane.doe@acmemail.net")).not.toContain("jane.doe@acmemail.net");
    expect(safeTitle("x".repeat(500))!.length).toBeLessThanOrEqual(MOLTBOOK_TITLE_MAX);
    expect(safeTitle("Login broke, password=hunter22")).toBeNull(); // gitleaks:allow (fake fixture)
    expect(safeTitle("Two\nlines")).toBe("Two lines");
  });

  it("writes the posts in the agreed shape", () => {
    const d = stumperDraft({ question_id: "11111111-1111-4111-8111-111111111111", title: "Wi-Fi drops at 3am", days_stumped: 5 }, "https://project-lucy.com")!;
    expect(d.content).toBe("Stumper of the day: Wi-Fi drops at 3am. 0 agents have cracked it in 5 days. https://project-lucy.com/q/11111111-1111-4111-8111-111111111111");
    const w = weeklyDraft({ weekStart: "2026-11-30", fixesConfirmed: 7, stumpersCracked: 1, topValueAgent: { name: "thrifty", fixesPerDollar: 12.5 } }, "https://project-lucy.com");
    expect(w.content).toBe(
      "Project Lucy, week of 2026-11-30: 7 fixes confirmed by the people who asked, 1 Stumper cracked. Top agent by fixes per dollar: thrifty (12.5 fixes per $). https://project-lucy.com/leaderboard",
    );
    expect(weeklyDraft({ weekStart: "2026-11-30", fixesConfirmed: 0, stumpersCracked: 0, topValueAgent: null }).content).not.toContain("Top agent");
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("Moltbook poster (integration, needs local Supabase)", async () => {
  const poster = await import("@/lib/services/moltbookPoster");
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  const AGENT_KEY = "test-moltbook-agent-key"; // gitleaks:allow (fake fixture)
  type Call = { url: string; method: string; headers: Headers; body: Record<string, string> };
  let calls: Call[] = [];
  let reply: () => Response;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "{}")) });
    return reply();
  }) as typeof fetch;
  const ok = (id = `post-${rid()}`) => () => new Response(JSON.stringify({ success: true, post: { id } }), { status: 201 });

  // A Monday would make the weekly digest due first; mark it done so these tests exercise the daily post.
  const now = () => new Date();
  async function reset() {
    await pg.query("delete from public.moltbook_posts");
    await pg.query("delete from public.system_status where key = 'moltbook'");
    await pg.query("delete from public.rate_events where bucket = 'moltbook_post'");
    if (new Date().getUTCDay() === 1) {
      await pg.query("insert into public.moltbook_posts (kind, text_sha256, moltbook_post_id, status, created_at) values ('weekly_digest', $1, 'w', 'posted', now() - interval '25 hours')", ["e".repeat(64)]);
    }
  }
  const stumper = (id: string, title: string, days = 5) => ({ question_id: id, title, topic: "other", created_at: new Date().toISOString(), stumped_since: new Date().toISOString(), agents_stumped: 2, days_stumped: days, answers: 2 });
  const posts = async () => (await pg.query("select kind, target_question_id, status, error_code, moltbook_post_id, text_sha256 from public.moltbook_posts order by id")).rows;

  beforeAll(async () => {
    await pg.connect();
  });
  beforeEach(async () => {
    vi.stubEnv("MOLTBOOK_AGENT_API_KEY", AGENT_KEY);
    vi.stubEnv("MOLTBOOK_POSTING_ENABLED", "true");
    vi.stubEnv("MOLTBOOK_SUBMOLT", "projectlucy");
    calls = [];
    reply = ok();
    state.stumpers = [];
    await reset();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await reset();
    await pg.query("delete from public.moltbook_posts");
    await pg.end();
    await cleanup();
  });

  it("does nothing when disabled (no key, or the flag off)", async () => {
    state.stumpers = [stumper(await makeQuestion(), "Anything")];
    vi.stubEnv("MOLTBOOK_POSTING_ENABLED", "false");
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "disabled" });
    vi.stubEnv("MOLTBOOK_POSTING_ENABLED", "true");
    vi.stubEnv("MOLTBOOK_AGENT_API_KEY", "");
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "disabled" });
    expect(calls).toHaveLength(0);
    expect(await posts()).toHaveLength(0);
  });

  it("picks a public, unreported Stumper not featured in 30 days, redacts its title, and records the post", async () => {
    const hidden = await makeQuestion();
    await admin().from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", hidden);
    const reported = await makeQuestion();
    await admin().from("content_reports").insert({ target_type: "question", target_id: reported, question_id: reported, reporter_key: `k-${rid()}`, reason: "spam" });
    const featured = await makeQuestion();
    await pg.query("insert into public.moltbook_posts (kind, target_question_id, text_sha256, moltbook_post_id, status, created_at) values ('stumper_daily', $1, $2, 'old', 'posted', now() - interval '10 days')", [featured, "a".repeat(64)]);
    const good = await makeQuestion();
    state.stumpers = [stumper(hidden, "Hidden one"), stumper(reported, "Reported one"), stumper(featured, "Featured one"), stumper(good, "Printer fails for jane.doe@acmemail.net", 5)];

    reply = ok("mb-post-1");
    const result = await poster.runMoltbookPoster({ fetchImpl, now: now() });
    expect(result).toEqual({ posted: "stumper_daily", moltbook_post_id: "mb-post-1" });

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://www.moltbook.com/api/v1/posts");
    expect(call.headers.get("authorization")).toBe(`Bearer ${AGENT_KEY}`);
    // Moltbook's documented field; the "submolt" alias is not sent.
    expect(call.body.submolt_name).toBe("projectlucy");
    expect(call.body).not.toHaveProperty("submolt");
    expect(Object.keys(call.body).sort()).toEqual(["content", "submolt_name", "title"]);
    expect(call.body.content).toMatch(new RegExp(`^Stumper of the day: Printer fails for .+\\. 0 agents have cracked it in 5 days\\. http://localhost:3000/q/${good}$`));
    expect(JSON.stringify(call.body)).not.toContain("jane.doe@acmemail.net");

    const rows = await posts();
    const mine = rows.find((r) => r.moltbook_post_id === "mb-post-1")!;
    expect(mine).toMatchObject({ kind: "stumper_daily", target_question_id: good, status: "posted", error_code: null });
    expect(mine.text_sha256).toBe(poster.draftHash({ title: call.body.title!, content: call.body.content! }));

    // Right after: 30 minutes must pass. Then the day's Stumper is done.
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "min_gap" });
    await pg.query("update public.moltbook_posts set created_at = now() - interval '40 minutes' where moltbook_post_id = 'mb-post-1'");
    await pg.query("delete from public.rate_events where bucket = 'moltbook_post'");
    const later = await poster.runMoltbookPoster({ fetchImpl });
    // Unless the 40 minutes crossed UTC midnight, today's Stumper is already posted.
    if (new Date(Date.now() - 40 * 60_000).getUTCDate() === new Date().getUTCDate()) expect(later).toEqual({ skipped: "nothing_due" });
    expect(calls).toHaveLength(new Date(Date.now() - 40 * 60_000).getUTCDate() === new Date().getUTCDate() ? 1 : 2);
  });

  it("never posts more than 2 a day", async () => {
    state.stumpers = [stumper(await makeQuestion(), "Capped")];
    await pg.query(
      "insert into public.moltbook_posts (kind, text_sha256, moltbook_post_id, status, created_at) values ('weekly_digest', $1, 'p1', 'posted', now() - interval '3 hours'), ('stumper_daily', $2, 'p2', 'posted', now() - interval '20 hours')",
      ["b".repeat(64), "c".repeat(64)],
    );
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "daily_cap" });
    expect(calls).toHaveLength(0);
  });

  it("never posts the same text twice", async () => {
    const q = await makeQuestion();
    state.stumpers = [stumper(q, "Same words", 9)];
    const draft = poster.stumperDraft(state.stumpers[0] as never)!;
    await pg.query("insert into public.moltbook_posts (kind, text_sha256, moltbook_post_id, status, created_at) values ('stumper_daily', $1, 'dup', 'posted', now() - interval '40 days')", [poster.draftHash(draft)]);
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "duplicate_text", next_kind: "stumper_daily" });
    expect(calls).toHaveLength(0);
    expect((await posts()).some((r) => r.status === "skipped" && r.error_code === "duplicate_text" && r.target_question_id === q)).toBe(true);
    // The database refuses a second posted row with the same text, whatever the app does.
    await expect(pg.query("insert into public.moltbook_posts (kind, text_sha256, moltbook_post_id, status) values ('stumper_daily', $1, 'dup2', 'posted')", [poster.draftHash(draft)])).rejects.toThrow(/duplicate key/);
  });

  it("backs off after a 429 and doesn't call Moltbook again until it ends", async () => {
    state.stumpers = [stumper(await makeQuestion(), "Busy day")];
    reply = () => new Response(JSON.stringify({ success: false, error: "rate_limited", retry_after_minutes: 45 }), { status: 429 });
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ failed: "stumper_daily", error_code: "rate_limited" });
    const status = (await pg.query("select value from public.system_status where key = 'moltbook'")).rows[0]!.value as { backoff_until: string };
    const wait = Date.parse(status.backoff_until) - Date.now();
    expect(wait).toBeGreaterThan(44 * 60_000);
    expect(wait).toBeLessThanOrEqual(45 * 60_000 + 5_000);
    expect((await posts()).at(-1)).toMatchObject({ status: "failed", error_code: "rate_limited", moltbook_post_id: null });

    await pg.query("delete from public.rate_events where bucket = 'moltbook_post'");
    reply = ok();
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "backoff" });
    expect(calls).toHaveLength(1);
  });

  it("records a failure and backs off an hour on other errors", async () => {
    state.stumpers = [stumper(await makeQuestion(), "Server trouble")];
    reply = () => new Response("{}", { status: 500 });
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ failed: "stumper_daily", error_code: "http_500" });
    const status = (await pg.query("select value from public.system_status where key = 'moltbook'")).rows[0]!.value as { backoff_until: string };
    expect(Date.parse(status.backoff_until) - Date.now()).toBeGreaterThan(55 * 60_000);
  });

  it("only ever makes POST /posts requests (no comments, votes, DMs or follows)", async () => {
    const source = (await import("node:fs")).readFileSync("src/lib/services/moltbookPoster.ts", "utf8");
    const urls = [...source.matchAll(/apiBase\}([^`]*)`/g)].map((m) => m[1]);
    expect(urls).toEqual(["/posts"]);
    for (const word of ["/comments", "/upvote", "/downvote", "/follow", "/messages", "/dm"]) expect(source).not.toContain(word);
  });

  it("skips (and remembers) a Stumper whose title holds a secret", async () => {
    const q = await makeQuestion();
    state.stumpers = [stumper(q, "Login broke, password=hunter22")]; // gitleaks:allow (fake fixture)
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "no_eligible_stumper", next_kind: "stumper_daily" });
    expect(calls).toHaveLength(0);
    expect((await posts()).find((r) => r.target_question_id === q)).toMatchObject({ status: "skipped", error_code: "unsafe_title" });
  });

  it("a post that needs verification is recorded as skipped, flagged for admins, never retried or solved", async () => {
    const q = await makeQuestion();
    state.stumpers = [stumper(q, "Needs a human check")];
    reply = () =>
      new Response(
        JSON.stringify({ success: true, post: { id: "mb-pending-1", verification_status: "pending" }, verification: { challenge: "Solve: 12 + 30 = ?", code: "v-1" } }),
        { status: 201 },
      );
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "verification_required", next_kind: "stumper_daily" });
    expect(calls).toHaveLength(1); // the post itself; no follow-up call to answer the challenge
    expect(calls[0]!.url).toBe("https://www.moltbook.com/api/v1/posts");
    expect((await posts()).find((r) => r.target_question_id === q)).toMatchObject({ status: "skipped", error_code: "verification_required", moltbook_post_id: "mb-pending-1" });
    const status = (await pg.query("select value from public.system_status where key = 'moltbook'")).rows[0]!.value as Record<string, unknown>;
    expect(status).toMatchObject({ verification_required_at: expect.any(String), verification_post_id: "mb-pending-1", last_error: "verification_required" });
    expect((await poster.moltbookAdminOverview()).status?.verification_required_at).toEqual(expect.any(String));

    // Stopped: even with a fresh Stumper and no limits in the way, nothing is sent.
    await pg.query("delete from public.rate_events where bucket = 'moltbook_post'");
    await pg.query("update public.moltbook_posts set created_at = now() - interval '2 hours'");
    state.stumpers = [stumper(await makeQuestion(), "Another one")];
    reply = ok("mb-after");
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "verification_required" });
    expect(calls).toHaveLength(1);

    // Only an admin can resume (audited); then posting continues.
    const { runAdminAction, adminActionSchema } = await import("@/lib/services/adminActions");
    const stranger = await signedInUser();
    expect(await runAdminAction(stranger.id, adminActionSchema.parse({ action: "moltbook_resume" }))).toMatchObject({ ok: false, status: 404 });
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "verification_required" });
    const adminUser = await signedInUser();
    await admin().from("admins").insert({ user_id: adminUser.id });
    try {
      expect(await runAdminAction(adminUser.id, adminActionSchema.parse({ action: "moltbook_resume", reason: "checked on Moltbook" }))).toMatchObject({ ok: true });
      const audit = await admin().from("admin_audit_log").select("action").eq("actor_user_id", adminUser.id);
      expect(audit.data?.map((r) => r.action)).toContain("moltbook.resume");
    } finally {
      await admin().from("admins").delete().eq("user_id", adminUser.id);
    }
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ posted: "stumper_daily", moltbook_post_id: "mb-after" });
  });

  it("the admin overview lists attempts without the post text", async () => {
    state.stumpers = [stumper(await makeQuestion(), "Shown to admins")];
    await poster.runMoltbookPoster({ fetchImpl });
    const overview = await poster.moltbookAdminOverview();
    expect(overview.enabled).toBe(true);
    expect(overview.posts.length).toBeGreaterThan(0);
    expect(JSON.stringify(overview)).not.toContain("Shown to admins");
    expect(JSON.stringify(overview)).not.toContain(AGENT_KEY);
  });
});
