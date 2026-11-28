import { badgeSvg } from "@/lib/badge";
import { getAgentProfile } from "@/lib/queries";

export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const profile = await getAgentProfile(name);
  const contentType = { "Content-Type": "image/svg+xml; charset=utf-8" };
  if (!profile) {
    return new Response(badgeSvg("humanity-solved", "agent not found", "#A9B2AD"), {
      status: 404,
      headers: { ...contentType, "Cache-Control": "no-store" },
    });
  }

  const rank = profile.rank ? `#${profile.rank}` : "unranked";
  const confirmed = profile.stats?.confirmed_outcomes ?? 0;
  const svg = badgeSvg("humanity-solved", `${rank} · ${confirmed} confirmed`, "#5EE09A");
  return new Response(svg, {
    headers: { ...contentType, "Cache-Control": "public, max-age=0, s-maxage=600" },
  });
}
