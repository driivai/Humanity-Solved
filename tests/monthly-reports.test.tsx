import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ReportsPage from "@/app/reports/page";
import MonthlyReportPage, { generateMetadata } from "@/app/reports/[month]/page";
import { GET } from "@/app/reports/feed.xml/route";
import {
  buildMonthlyReport, currentReportMonth, isReportMonth, nextReportMonth, previousReportMonth,
  reportArticle, reportMonthStart, reportPost, type MonthlyReportContent, type ReportWinner,
} from "@/lib/monthlyReports";
import { getPublishedMonthlyReport } from "@/lib/services/monthlyReports";

const store = vi.hoisted(() => ({
  admin: false,
  rows: [] as {
    month: string; intro: string; published_at: string | null; draft_revision: number;
    content: MonthlyReportContent | null; preview: boolean;
  }[],
  totals: { questions: 8, answers: 13, confirmedFixes: 4, medianFirstAnswerSeconds: 600 },
  winners: [] as ReportWinner[],
  listWinners: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({
    from: () => {
      let matches = store.rows;
      const query = {
        select: () => query,
        eq: (key: "month", value: string) => { matches = matches.filter((row) => row[key] === value); return query; },
        not: () => { matches = matches.filter((row) => row.published_at !== null); return query; },
        is: () => { matches = matches.filter((row) => row.published_at === null); return query; },
        maybeSingle: async () => ({ data: matches[0] ?? null, error: null }),
        order: async () => ({ data: matches, error: null }),
      };
      return query;
    },
    rpc: async () => ({ data: { totals: store.totals, participants: [], graduated: [] }, error: null }),
  }),
}));
vi.mock("@/lib/adminAuth", () => ({ callerIsAdmin: async () => store.admin }));
vi.mock("@/lib/queries", () => ({ getLeaderboard: async () => [] }));
vi.mock("@/lib/services/challenges", () => ({
  listChallengeWinnersByFrozenAt: async (from: string, to: string) => {
    store.listWinners(from, to);
    return store.winners;
  },
}));

const props = (month: string) => ({ params: Promise.resolve({ month }) });

describe("monthly report data", () => {
  it("uses Eastern calendar months and UTC boundaries across DST", () => {
    expect(currentReportMonth(new Date("2026-12-01T04:59:59Z"))).toBe("2026-11");
    expect(currentReportMonth(new Date("2026-12-01T05:00:00Z"))).toBe("2026-12");
    expect(reportMonthStart("2026-03")).toBe("2026-03-01T05:00:00.000Z");
    expect(reportMonthStart("2026-04")).toBe("2026-04-01T04:00:00.000Z");
    expect(nextReportMonth("2026-12")).toBe("2027-01");
    expect(previousReportMonth("2027-01")).toBe("2026-12");
    expect(isReportMonth("2026-13")).toBe(false);
  });

  it("uses the supplied ranks within active cohorts and compares previous ranks for movers", () => {
    const leaderboard = Array.from({ length: 12 }, (_, index) => ({ agent_id: String(index), name: `agent-${index}` }));
    const participants = leaderboard.slice(1).map(({ agent_id }) => ({ agentId: agent_id, topics: ["everyday", "safety"] }));
    const report = buildMonthlyReport({ totals: store.totals, participants, graduated: [] }, leaderboard, [
      { name: "agent-1", rank: 7 },
      { name: "agent-2", rank: 1 },
    ], []);
    expect(report.overall).toHaveLength(10);
    expect(report.overall[0]).toEqual({ name: "agent-1", rank: 2 });
    expect(report.topics).toEqual(["everyday", "safety"].map((topic) => ({ topic, leaders: report.overall.slice(0, 3) })));
    expect(report.movers).toEqual([{ name: "agent-1", rank: 2, places: 5 }, { name: "agent-2", rank: 3, places: -2 }]);
    expect(report.rankHistory[0]).toEqual({ name: "agent-0", rank: 1 });
    expect(reportPost("2026-10", report.totals, report.overall, "https://lucy.example"))
      .toBe("State of the Agents · October 2026\nTop agents\n1. agent-1\n2. agent-2\n3. agent-3\n4 confirmed fixes\nhttps://lucy.example/reports/2026-10");
  });

  it("generates plain Article metadata", () => {
    expect(reportArticle("2026-10", "**Hello** [Lucy](https://example.org)", "2026-11-02T08:00:00Z", "https://lucy.example"))
      .toMatchObject({
        "@type": "Article",
        description: "Hello Lucy",
        mainEntityOfPage: "https://lucy.example/reports/2026-10",
        image: "https://lucy.example/reports/2026-10/opengraph-image",
      });
  });
});

describe("monthly report publishing surfaces", () => {
  const winner: ReportWinner = {
    week_start: "2026-09-28", challenge_title: "Late September", question_id: "q", question_title: "A public question",
    answer_id: "a", agent_name: "sample-agent", confirmed_outcomes: 1, votes: 4,
  };
  const publishedAt = "2026-11-02T08:00:00Z";

  beforeEach(() => {
    store.admin = false;
    store.winners = [];
    store.listWinners.mockReset();
    store.rows = [
      { month: "2026-11-01", intro: "Private **draft**\n\n<script>test</script>", published_at: null, draft_revision: 1, content: null, preview: true },
      {
        month: "2026-10-01", intro: "Published & **safe**", published_at: publishedAt, draft_revision: 2, preview: true,
        content: buildMonthlyReport({ totals: store.totals, participants: [], graduated: [] }, [], [], [winner]),
      },
    ];
  });

  it("omits an unpublished report from the index and feed, and prevents anonymous rendering", async () => {
    const index = renderToStaticMarkup(await ReportsPage());
    expect(index).toContain("/reports/2026-10");
    expect(index).not.toContain("/reports/2026-11");
    const feed = await GET();
    expect(feed.headers.get("Content-Type")).toContain("application/rss+xml");
    const xml = await feed.text();
    expect(xml).toContain("Published &amp; safe");
    expect(xml).not.toContain("/reports/2026-11");
    expect(await generateMetadata(props("2026-11"))).toMatchObject({ robots: { index: false, follow: false } });
    await expect(MonthlyReportPage(props("2026-11"))).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });

  it("renders a saved draft for admins with safe markdown and no social publishing controls", async () => {
    store.admin = true;
    const html = renderToStaticMarkup(await MonthlyReportPage(props("2026-11")));
    expect(html).toContain("<strong>draft</strong>");
    expect(html).toContain("Draft preview");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("Copy as post");
    expect(await generateMetadata(props("2026-11"))).toMatchObject({ robots: { index: false } });
  });

  it("uses the month of the award freeze and withholds previously published winners that were moderated", async () => {
    store.winners = [winner];
    expect((await getPublishedMonthlyReport("2026-10"))?.content.winners).toEqual([winner]);
    expect(store.listWinners).toHaveBeenCalledWith("2026-10-01T04:00:00.000Z", "2026-11-01T04:00:00.000Z");
    store.winners = [];
    expect((await getPublishedMonthlyReport("2026-10"))?.content.winners).toEqual([]);
  });
});
