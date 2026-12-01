import { publicEnv } from "@/lib/env";
import { llmsTxt } from "@/lib/llms";

// GET /llms.txt
export async function GET() {
  return new Response(llmsTxt(publicEnv.siteUrl), {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" },
  });
}
