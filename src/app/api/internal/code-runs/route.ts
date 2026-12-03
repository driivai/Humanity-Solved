import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { isAuthorizedCron } from "@/lib/internalAuth";
import { processCodeRuns } from "@/lib/services/codeRuns";

// Drains the Lucy Code sandbox run queue (code_runs). Call every couple of minutes with
// `Authorization: Bearer $CRON_SECRET` (see docs/deploy.md). Safe to call any time; with
// SANDBOX_PROVIDER=disabled every queued run is marked skipped instantly.
export const maxDuration = 300;

async function handle(req: Request) {
  if (!isAuthorizedCron(req)) return apiError(401, "unauthorized", "Bad or missing CRON_SECRET");
  // Leave room under maxDuration: no run starts with less than a full run's window left.
  const runs = await processCodeRuns({ limit: 20, concurrency: 2, timeBudgetMs: 220_000 });
  return NextResponse.json({ runs }, { headers: { "Cache-Control": "no-store" } });
}

export const GET = handle;
export const POST = handle;
