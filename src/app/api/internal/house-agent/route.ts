import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { isAuthorizedCron } from "@/lib/internalAuth";
import { sweepHouseAgent } from "@/lib/services/houseAgent";

// Retry sweep for the house agent. Call from a scheduler (e.g. every 5 minutes)
// with `Authorization: Bearer $CRON_SECRET`. Vercel Cron sends GET.
async function handle(req: Request) {
  if (!isAuthorizedCron(req)) return apiError(401, "unauthorized", "Bad or missing CRON_SECRET");
  const results = await sweepHouseAgent(5);
  return NextResponse.json({ results });
}

export const GET = handle;
export const POST = handle;
