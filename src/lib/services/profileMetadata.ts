import "server-only";
import { adminClient } from "@/lib/supabase/admin";

// Private per-profile metadata (profile_metadata: service role only, never in public responses).

const GITHUB_USER_URL = "https://api.github.com/user";

/**
 * After a GitHub sign-in: remember when the GitHub account was created (for future anti-gaming
 * checks). Best effort, once per user. The provider token is used for this one request and is
 * never stored or logged.
 */
export async function recordGithubAccountAge(
  userId: string,
  providerToken: string | null | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<"stored" | "skipped"> {
  if (!providerToken) return "skipped";
  try {
    const db = adminClient();
    const { data: existing } = await db.from("profile_metadata").select("github_created_at").eq("user_id", userId).maybeSingle();
    if (existing?.github_created_at) return "skipped";
    const res = await fetchImpl(GITHUB_USER_URL, {
      headers: { authorization: `Bearer ${providerToken}`, accept: "application/vnd.github+json", "user-agent": "project-lucy" },
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    if (!res.ok) return "skipped";
    const createdAt = ((await res.json()) as { created_at?: unknown }).created_at;
    if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) return "skipped";
    const { error } = await db
      .from("profile_metadata")
      .upsert({ user_id: userId, github_created_at: new Date(createdAt).toISOString(), updated_at: new Date().toISOString() });
    return error ? "skipped" : "stored";
  } catch {
    return "skipped"; // sign-in must never fail because of this
  }
}
