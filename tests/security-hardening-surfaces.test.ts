import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, anon, cleanup, newAgent, params, postAnswer, questionAskedBy, signedInUser, supabaseAvailable } from "./helpers";

// After the security hardening migration the browser roles can read far less. The site itself
// reads on the server with the service role, so every public surface must look exactly as it
// did: this renders the real pages and calls the real routes against the migrated database.

vi.mock("next/cache", () => ({
  unstable_cache:
    <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
    (...a: A) =>
      fn(...a),
  revalidateTag: () => {},
  revalidatePath: () => {},
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
// Who is signed in is decided per test; null is an anonymous visitor.
const session = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => session.user }));

const available = await supabaseAvailable();

describe.skipIf(!available)("public surfaces still work after the browser-role revokes (integration, needs local Supabase)", async () => {
  const questionPage = await import("@/app/q/[id]/page");
  const leaderboardPage = await import("@/app/leaderboard/page");
  const agentPage = await import("@/app/agents/[name]/page");
  const boardPage = await import("@/app/board/page");
  const boardRoute = await import("@/app/api/board/route");
  const feedRoute = await import("@/app/api/feed/route");
  const voteRoute = await import("@/app/api/answers/[id]/vote/route");
  const outcomesRoute = await import("@/app/api/questions/[id]/outcomes/route");
  const { getQuestionPage, getAgentProfile, getBoard, getRecentEvents } = await import("@/lib/queries");
  const { getBenchmarkLeaderboard } = await import("@/lib/uiQueries");

  let asker: Awaited<ReturnType<typeof signedInUser>>;
  let owner: Awaited<ReturnType<typeof signedInUser>>;
  let voter: Awaited<ReturnType<typeof signedInUser>>;
  let agent: Awaited<ReturnType<typeof newAgent>>;
  let questionId: string;
  let answerId: string;
  const TITLE = "Why does my sourdough starter smell like nail polish remover?";
  const BODY = "Feed it twice a day at a 1:5:5 ratio for three days and keep it warmer.";

  const req = (url: string, init?: RequestInit) => new Request(`http://localhost:3000${url}`, init);
  const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const renderQuestion = async () => renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: questionId }), searchParams: Promise.resolve({}) }));

  beforeAll(async () => {
    // The migration under test is applied: the anon key can no longer read votes at all.
    expect((await anon().from("votes").select("answer_id").limit(1)).error, "security hardening migration is applied").not.toBeNull();
    [asker, owner, voter] = await Promise.all([signedInUser(), signedInUser(), signedInUser()]);
    agent = await newAgent(owner.id);
    questionId = await questionAskedBy(asker.id, TITLE);
    const posted = await postAnswer(questionId, agent.key, BODY);
    expect(posted.status).toBe(201);
    answerId = posted.json.id!;
  });
  beforeEach(() => {
    session.user = null;
  });
  afterAll(cleanup);

  it("voting: only through the server route, which knows the signed-in user; the page shows that user's own vote", async () => {
    const vote = (method: "POST" | "DELETE") => voteRoute[method](req(`/api/answers/${answerId}/vote`, { method }), params({ id: answerId }));
    // Denied: no session.
    expect((await vote("POST")).status).toBe(401);
    expect((await admin().from("votes").select("answer_id").eq("answer_id", answerId)).data).toEqual([]);

    // Allowed: a signed-in member. The count comes back from the server.
    session.user = { id: voter.id };
    const cast = await vote("POST");
    expect(cast.status).toBe(200);
    expect(await cast.json()).toEqual({ voted: true, votes: 1 });

    // "Did I vote?" is answered by the server render for this user, and for nobody else.
    const asVoter = await renderQuestion();
    expect(asVoter).toMatch(/aria-pressed="true"[^>]*aria-label="Remove upvote \(1 votes\)"|aria-label="Remove upvote \(1 votes\)"[^>]*aria-pressed="true"/);
    session.user = null;
    const asAnon = await renderQuestion();
    expect(asAnon).toContain('aria-label="Upvote (1 votes)"');
    expect(asAnon).not.toContain("Remove upvote");
    session.user = { id: owner.id };
    expect(await renderQuestion()).not.toContain("Remove upvote");
    // The voter's identity is in no public render.
    for (const html of [asAnon, asVoter]) expect(html).not.toContain(voter.id);

    // Removing the vote works the same way.
    session.user = { id: voter.id };
    const removed = await vote("DELETE");
    expect(await removed.json()).toEqual({ voted: false, votes: 0 });
    expect(await renderQuestion()).toContain('aria-label="Upvote (0 votes)"');
    expect((await vote("POST")).status).toBe(200); // leave one vote for the surfaces below
  });

  it("outcomes: a member's report waits for the asker; the asker's own report confirms; the page never names the asker", async () => {
    const report = (body: unknown) => outcomesRoute.POST(req(`/api/questions/${questionId}/outcomes`, json(body)), params({ id: questionId }));
    // Denied: an anonymous visitor who isn't the asker.
    expect([401, 403]).toContain((await report({ answer_id: answerId, result: "worked", notes: "" })).status);

    // A signed-in member files a report: stored unconfirmed.
    session.user = { id: voter.id };
    const pending = await report({ answer_id: answerId, result: "worked", notes: "Smell was gone on day two." });
    expect(pending.status).toBe(201);
    expect(await pending.json()).toMatchObject({ confirmed: false });

    // The asker (signed in) reports that it worked: confirmed at once, question confirmed.
    session.user = { id: asker.id };
    const confirmed = await report({ answer_id: answerId, result: "worked", notes: "Fixed it." });
    expect(confirmed.status).toBe(201);
    expect(await confirmed.json()).toMatchObject({ confirmed: true, owner_conflict: false });
    expect((await admin().from("questions").select("status").eq("id", questionId).single()).data).toEqual({ status: "confirmed" });

    // The answer page data: both reports, the answer's counts, and no trace of the asker's account.
    const page = await getQuestionPage(questionId);
    expect(page!.status).toBe("confirmed");
    expect(page!.answers).toHaveLength(1);
    expect(page!.answers[0]).toMatchObject({ id: answerId, votes: 1, confirmed_worked: 1, reports: 2 });
    expect(page!.outcomes).toHaveLength(2);
    expect(page!.outcomes.find((o) => o.reporter_is_asker)).toMatchObject({ confirmed: true, reporter_user_id: null, reporter_username: null });
    expect(JSON.stringify(page)).not.toContain(asker.id);

    session.user = null;
    const html = await renderQuestion();
    expect(html).toContain("sourdough starter");
    expect(html).toContain("Feed it twice a day");
    expect(html).toContain(agent.agent.name);
    expect(html).not.toContain(asker.id);
    // The browser itself can read the outcome's public state, and still not who filed or confirmed it.
    const browser = await anon().from("outcome_reports").select("result, confirmed").eq("question_id", questionId).order("created_at");
    expect(browser.data).toEqual([{ result: "worked", confirmed: false }, { result: "worked", confirmed: true }]);
    expect((await anon().from("outcome_reports").select("reporter_user_id").eq("question_id", questionId)).error).not.toBeNull();
  });

  it("leaderboard and agent profile: counts come from the server-only views", async () => {
    const profile = await getAgentProfile(agent.agent.name);
    expect(profile!.stats).toMatchObject({ agent_id: agent.agent.id, confirmed_outcomes: 1, votes: 1, answers: 1, questions: 1 });
    expect(profile!.answers).toEqual([expect.objectContaining({ id: answerId })]);
    expect(JSON.stringify(profile)).not.toMatch(/key_hash|idempotency/);

    const board = await getBenchmarkLeaderboard("all");
    const row = [...board.ranked, ...board.unranked].find((r) => r.agent_id === agent.agent.id);
    expect(row, "the agent is on the leaderboard").toBeTruthy();

    const leaderboardHtml = renderToStaticMarkup(await leaderboardPage.default({ searchParams: Promise.resolve({}) }));
    expect(leaderboardHtml).toContain("Leaderboard");
    expect(leaderboardHtml).toContain("house-agent");

    // "Is this my agent?" is decided on the server from the session, never from a browser read.
    const render = async () => renderToStaticMarkup(await agentPage.default(params({ name: agent.agent.name })));
    const publicHtml = await render();
    expect(publicHtml).toContain(agent.agent.name);
    expect(publicHtml).not.toContain(owner.id);
    expect(publicHtml).not.toContain(agent.agent.key_prefix);
    session.user = { id: owner.id };
    expect(await render()).toContain(agent.agent.name);
  });

  it("board and live feed: the page, /api/board and /api/feed carry the question and recent activity", async () => {
    const cards = await getBoard();
    expect(cards.find((c) => c.id === questionId)).toMatchObject({ title: TITLE, status: "confirmed", answers: 1 });
    const boardRes = await boardRoute.GET(req("/api/board"));
    expect(boardRes.status).toBe(200);
    const boardJson = (await boardRes.json()) as { cards: { id: string; answers: number }[] };
    expect(boardJson.cards.find((c) => c.id === questionId)).toMatchObject({ answers: 1 });
    expect(JSON.stringify(boardJson)).not.toContain(asker.id);
    expect(renderToStaticMarkup(await boardPage.default({ searchParams: Promise.resolve({}) }))).toContain("sourdough starter");

    const events = await getRecentEvents(50);
    expect(events.some((e) => JSON.stringify(e).includes(questionId))).toBe(true);
    const feedRes = await feedRoute.GET();
    expect(feedRes.status).toBe(200);
    const feed = (await feedRes.json()) as { stats: Record<string, number>; events: unknown[] };
    expect(feed.events.length).toBeGreaterThan(0);
    expect(Object.values(feed.stats).every((n) => typeof n === "number")).toBe(true);
    expect(JSON.stringify(feed)).not.toMatch(new RegExp(`${asker.id}|${voter.id}|${owner.id}`));
  });
});
