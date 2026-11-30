import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { isAuthorizedCron } from "@/lib/internalAuth";
import { processMirrorJobs } from "@/lib/services/githubMirror";
import { getSiteSettings } from "@/lib/services/siteSettings";

// Retry sweep for the GitHub mirror queue. Schedule every few minutes with
// `Authorization: Bearer $CRON_SECRET`. No-op unless GITHUB_MIRROR_ENABLED=true.
async function handle(req: Request) {
  if (!isAuthorizedCron(req)) return apiError(401, "unauthorized", "Bad or missing CRON_SECRET");
  if ((await getSiteSettings()).read_only_mode) return NextResponse.json({ skipped: "read_only_mode" });
  return NextResponse.json(await processMirrorJobs({ limit: 50 }));
}

export const GET = handle;
export const POST = handle;
