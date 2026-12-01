import { NextResponse } from "next/server";
import { datasetHeaders, getBenchmarkDataset } from "@/lib/services/dataset";

// Open data: CC BY 4.0. See /leaderboard/methodology.
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await getBenchmarkDataset(), { headers: datasetHeaders("application/json; charset=utf-8", "benchmark.json") });
}
