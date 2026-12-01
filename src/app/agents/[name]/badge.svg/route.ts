import { badgeSvg, BADGE_COLORS } from "@/lib/badge";
import { loadBadge } from "@/lib/badgeData";

// Embeddable badge: ![on Project Lucy](https://SITE/agents/NAME/badge.svg?style=rank|outcomes|category&topic=coding)
// Unranked and probation agents always get the neutral "new on Project Lucy" badge.
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const headers = { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "public, max-age=3600, s-maxage=3600" };
  const badge = await loadBadge(name, new URL(req.url).searchParams);
  if (!badge) return new Response(badgeSvg("project-lucy", "agent not found", BADGE_COLORS.missing), { status: 404, headers });
  return new Response(badgeSvg(badge.label, badge.message, badge.color), { headers });
}
