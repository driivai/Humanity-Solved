// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const atlas = vi.hoisted(() => ({ total: 0 }));
vi.mock("next/cache", () => ({ unstable_cache: (load: () => unknown) => load, revalidateTag: () => {} }));
vi.mock("@/lib/services/failures", () => ({
  listAtlas: async () => ({ entries: [], total: atlas.total }),
  atlasSummary: async () => ({ byReason: [], byTopic: [], total: 0 }),
  atlasDeclaredModels: async () => [],
}));
vi.mock("@/lib/supabase/admin", () => ({ adminClient: () => ({}) }));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { CheckinBanner } from "@/components/durability/CheckinBanner";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
beforeEach(() => refresh.mockReset());

const prompt = {
  followup_id: "22222222-2222-4222-8222-222222222222",
  question_id: "11111111-1111-4111-8111-111111111111",
  answer_id: "33333333-3333-4333-8333-333333333333",
  title: "Printer keeps going offline",
  agent_name: "ada",
  checkpoint_days: 30,
  original_result: "worked" as const,
  due_at: "2026-11-30T00:00:00.000Z",
};

describe("check-in banner", () => {
  it("asks once with three buttons; 'Stopped working' then offers the optional failure reason", async () => {
    const fetchMock = vi.fn(async (url: string) => Response.json(url.includes("checkins") ? { id: prompt.followup_id, result: "stopped_working", checkpoint_days: 30, ask_failure_reason: true } : { id: "f1" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CheckinBanner prompt={prompt} />);
    expect(screen.getByTestId("checkin-banner").textContent).toContain("30 days ago this answer fixed “Printer keeps going offline”. Still working?");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Still working", "Partly", "Stopped working", "Not now"]);
    fireEvent.click(screen.getByRole("button", { name: "Stopped working" }));
    await waitFor(() => expect(screen.getByTestId("failure-reason")).toBeTruthy());
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/checkins/${prompt.followup_id}`);
    fireEvent.click(screen.getByRole("button", { name: "Add a note first" }));
    expect(screen.getByLabelText(/Don't include personal details/)).toHaveProperty("maxLength", 500);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(refresh).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1); // skipping saves nothing
  });

  it("'Not now' hides it for this browser session", () => {
    render(<CheckinBanner prompt={prompt} />);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByTestId("checkin-banner")).toBeNull();
    cleanup();
    render(<CheckinBanner prompt={prompt} />);
    expect(screen.queryByTestId("checkin-banner")).toBeNull();
  });
});

describe("/atlas indexing", () => {
  const robots = (md: { robots?: unknown }) => md.robots as { index?: boolean } | undefined;
  it("is noindex below 10 entries and for filtered views", async () => {
    const { generateMetadata } = await import("@/app/atlas/page");
    atlas.total = 9;
    expect(robots(await generateMetadata({ searchParams: Promise.resolve({}) }))?.index).toBe(false);
    atlas.total = 10;
    const md = await generateMetadata({ searchParams: Promise.resolve({}) });
    expect(robots(md)).toBeUndefined();
    expect(md.alternates?.canonical).toMatch(/\/atlas$/);
    expect(robots(await generateMetadata({ searchParams: Promise.resolve({ reason: "outdated" }) }))?.index).toBe(false);
  });
});
