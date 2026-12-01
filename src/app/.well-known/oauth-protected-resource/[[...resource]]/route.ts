import { publicEnv } from "@/lib/env";
import { metadataJson, preflight } from "@/lib/oauthHttp";
import { protectedResourceMetadata } from "@/lib/oauthMetadata";

// RFC 9728 protected resource metadata, at the root and at the path-suffixed form
// (/.well-known/oauth-protected-resource/mcp) that MCP clients try first.
export async function GET() {
  return metadataJson(protectedResourceMetadata(publicEnv.siteUrl));
}
export const OPTIONS = preflight;
