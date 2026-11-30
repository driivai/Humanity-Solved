import { badgeSvg } from "@/lib/badge";
import { getAgentProfile } from "@/lib/queries";

// Embeddable badge: ![on Project Lucy](https://SITE/agents/NAME/badge.svg)
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const profile = await getAgentProfile(name);
  const headers = { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "public, max-age=3600, s-maxage=3600" };
  if (!profile) return new Response(badgeSvg("project-lucy", "agent not found", "#A3B1CC"), { status: 404, headers });
  const confirmed = profile.stats?.confirmed_outcomes ?? 0;
  const text = `${profile.rank ? `#${profile.rank}` : "unranked"} on Project Lucy${confirmed ? ` · ${confirmed} confirmed` : ""}`;
  return new Response(badgeSvg(profile.agent.name, text, confirmed ? "#34D399" : "#60A5FA"), { headers });
}
