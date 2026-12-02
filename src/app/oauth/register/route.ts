import { readJson } from "@/lib/http";
import { ipHashOf, oauthErrorResponse, oauthJson, preflight } from "@/lib/oauthHttp";
import { OAUTH_SCOPE } from "@/lib/oauthMetadata";
import { registerClient } from "@/lib/services/oauth";
import { getSiteSettings } from "@/lib/services/siteSettings";

// POST /oauth/register: dynamic client registration (RFC 7591). Public clients only; a client is
// just a name and its exact redirect URIs. 20 an hour per IP.
export async function POST(req: Request) {
  if ((await getSiteSettings()).read_only_mode) {
    return oauthErrorResponse({ ok: false, status: 503, error: "temporarily_unavailable", description: "The site is in read-only mode for maintenance.", retryAfter: 300 });
  }
  const body = await readJson(req, 16 * 1024);
  if (body === undefined) return oauthErrorResponse({ ok: false, status: 400, error: "invalid_client_metadata", description: "Send a JSON object with redirect_uris." });
  try {
    const result = await registerClient(body, ipHashOf(req));
    if (!result.ok) return oauthErrorResponse(result);
    return oauthJson(
      {
        client_id: result.client_id,
        client_id_issued_at: result.client_id_issued_at,
        client_name: result.client_name,
        redirect_uris: result.redirect_uris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: OAUTH_SCOPE,
      },
      201,
    );
  } catch {
    return oauthErrorResponse({ ok: false, status: 500, error: "server_error", description: "Something went wrong" });
  }
}
export const OPTIONS = preflight;
