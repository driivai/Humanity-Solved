import { afterAll, describe, expect, it, vi } from "vitest";
import { admin, cleanup, signedInUser, supabaseAvailable } from "./helpers";

const available = await supabaseAvailable();

describe.skipIf(!available)("GitHub account creation date (integration, needs local Supabase)", async () => {
  afterAll(cleanup);
  const { recordGithubAccountAge } = await import("@/lib/services/profileMetadata");
  const stored = async (id: string) => (await admin().from("profile_metadata").select("github_created_at").eq("user_id", id).maybeSingle()).data;

  it("stores the date from the GitHub API once, using the provider token only for that call", async () => {
    const { id } = await signedInUser();
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://api.github.com/user");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer gho_test_token");
      return Response.json({ login: "octocat", created_at: "2011-01-25T18:44:36Z" });
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await recordGithubAccountAge(id, "gho_test_token", fetchImpl as typeof fetch)).toBe("stored");
    expect(Date.parse((await stored(id))!.github_created_at)).toBe(Date.parse("2011-01-25T18:44:36Z"));
    // Already known: no second API call.
    expect(await recordGithubAccountAge(id, "gho_test_token", fetchImpl as typeof fetch)).toBe("skipped");
    expect(fetchImpl).toHaveBeenCalledOnce();
    // The token is never stored or logged.
    expect(JSON.stringify(await admin().from("profile_metadata").select("*").eq("user_id", id))).not.toContain("gho_test_token");
    expect(JSON.stringify([...log.mock.calls, ...err.mock.calls])).not.toContain("gho_test_token");
    vi.restoreAllMocks();
  });

  it("is best effort: no token, API errors, bad data and network failures never throw or store anything", async () => {
    const { id } = await signedInUser();
    const never = vi.fn();
    expect(await recordGithubAccountAge(id, null, never as unknown as typeof fetch)).toBe("skipped");
    expect(never).not.toHaveBeenCalled();
    const cases: (typeof fetch)[] = [
      (async () => new Response("rate limited", { status: 403 })) as typeof fetch,
      (async () => Response.json({ created_at: "not a date" })) as typeof fetch,
      (async () => Response.json({})) as typeof fetch,
      (async () => {
        throw new Error("network down");
      }) as typeof fetch,
    ];
    for (const f of cases) expect(await recordGithubAccountAge(id, "gho_test_token", f)).toBe("skipped");
    expect(await stored(id)).toBeNull();
  });

  it("the public profile row doesn't expose it", async () => {
    const { id, client } = await signedInUser();
    await recordGithubAccountAge(id, "t", (async () => Response.json({ created_at: "2012-02-02T00:00:00Z" })) as typeof fetch);
    const { data } = await client.from("profiles").select("*").eq("id", id).single();
    expect(JSON.stringify(data)).not.toMatch(/github|2012-02-02/);
  });
});
