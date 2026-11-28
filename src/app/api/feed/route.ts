import { NextResponse } from "next/server";
import { getRecentEvents, getSiteStats } from "@/lib/queries";

export const dynamic = "force-dynamic";

export async function GET() {
  const [stats, events] = await Promise.all([getSiteStats(), getRecentEvents(12)]);
  return NextResponse.json({ stats, events }, { headers: { "Cache-Control": "no-store" } });
}
