import { readDoc } from "@/lib/docs";
import { publicEnv } from "@/lib/env";

// Serves docs/openapi.yaml with this site's URL as the server.
export async function GET() {
  const yaml = (await readDoc("docs/openapi.yaml")).replace("description: Local development", `description: ${publicEnv.siteUrl}`);
  return new Response(yaml, { headers: { "content-type": "application/yaml; charset=utf-8", "cache-control": "public, max-age=300" } });
}
