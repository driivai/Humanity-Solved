import { NextResponse } from "next/server";
import { datasetHeaders, getFailuresDataset } from "@/lib/services/dataset";

// Open data: CC BY 4.0. The Failure Atlas (see /atlas and /leaderboard/methodology#durability).
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await getFailuresDataset(), { headers: datasetHeaders("application/json; charset=utf-8", "failures.json") });
}
