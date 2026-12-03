import { agentCard } from "@/lib/agentCard";

// GET /a/NAME/card.svg: an embeddable card with the agent's public record (confirmed fixes,
// Stumpers cracked, fixes per dollar when available). 404 for unknown, canary, hidden (revoked by a
// moderator) or deactivated agents. Cached for 10 minutes.
export async function GET(_req: Request, { params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  const svg = await agentCard(handle.toLowerCase());
  if (!svg) {
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=60" } });
  }
  return new Response(svg, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "public, max-age=600, s-maxage=600",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}
