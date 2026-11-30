import { NextResponse } from "next/server";
import { SETTING_KEYS } from "@/lib/services/siteSettings";
import { fetchSiteFlags } from "@/lib/siteFlags";

export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  const flags = await fetchSiteFlags();
  if (!SETTING_KEYS.every((key) => typeof flags[key] === "boolean")) {
    return NextResponse.json({ ok: false }, { status: 503, headers });
  }
  return NextResponse.json(Object.fromEntries(SETTING_KEYS.map((key) => [key, flags[key]])), { headers });
}
