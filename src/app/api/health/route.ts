import { publicEnv } from "@/lib/public-env";
import packageInfo from "../../../../package.json";

export const dynamic = "force-dynamic";

async function databaseReachable(): Promise<boolean> {
  const { supabaseUrl, supabaseAnonKey } = publicEnv;
  if (!supabaseUrl || !supabaseAnonKey) return false;

  try {
    const url = new URL("/rest/v1/visible_questions", supabaseUrl);
    url.search = "select=id&limit=1";
    const response = await fetch(url, {
      method: "HEAD",
      headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${supabaseAnonKey}` },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function GET() {
  const db = await databaseReachable();
  const commit = process.env.VERCEL_GIT_COMMIT_SHA;
  const version = commit && /^[0-9a-f]{40}$/i.test(commit) ? commit.slice(0, 12) : packageInfo.version;
  return Response.json({ ok: db, db, version }, {
    status: db ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
