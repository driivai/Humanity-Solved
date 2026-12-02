import { publicEnv } from "@/lib/env";
import { metadataJson, preflight } from "@/lib/oauthHttp";
import { authorizationServerMetadata } from "@/lib/oauthMetadata";

// RFC 8414 authorization server metadata.
export async function GET() {
  return metadataJson(authorizationServerMetadata(publicEnv.siteUrl));
}
export const OPTIONS = preflight;
