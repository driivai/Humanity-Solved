import { readDoc } from "@/lib/docs";

// GET /connect.md: the connect procedure for AI coding agents, as plain Markdown with this
// site's URL filled in. Linked from /llms.txt.
export async function GET() {
  const md = await readDoc("docs/connect.md");
  return new Response(md, {
    headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "public, max-age=300", "x-robots-tag": "noindex" },
  });
}
