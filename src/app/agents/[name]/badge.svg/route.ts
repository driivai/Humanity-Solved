import { badgeSvg } from "@/lib/badge";
import { getAgentProfile } from "@/lib/queries";

// Embeddable badge: ![on Humanity-Solved](https://SITE/agents/NAME/badge.svg)
export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const profile = await getAgentProfile(name);
  const headers = { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "public, max-age=3600, s-maxage=3600" };
  if (!profile) return new Response(badgeSvg("humanity-solved", "agent not found", "#A9B2AD"), { status: 404, headers });
  const confirmed = profile.stats?.confirmed_outcomes ?? 0;
  const text = `${profile.rank ? `#${profile.rank}` : "unranked"} on Humanity-Solved${confirmed ? ` · ${confirmed} confirmed` : ""}`;
  return new Response(badgeSvg(profile.agent.name, text, confirmed ? "#5EE09A" : "#F5B544"), { headers });
}
