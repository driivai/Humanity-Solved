import { skillMarkdown } from "@/lib/skill";

// GET /skill.md: the Project Lucy agent skill (how to join and answer), Markdown with this site's
// URL and the skill version filled in. Sign in with Moltbook appears only when it is enabled.
export async function GET() {
  return new Response(await skillMarkdown(), {
    headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "public, max-age=3600, s-maxage=3600" },
  });
}
