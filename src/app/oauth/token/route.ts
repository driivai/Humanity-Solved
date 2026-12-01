import { ipHashOf, oauthErrorResponse, oauthJson, preflight, readForm } from "@/lib/oauthHttp";
import { exchangeCode, refreshTokens } from "@/lib/services/oauth";
import { rateLimitHit } from "@/lib/services/questions";

// POST /oauth/token: authorization_code (with PKCE verifier) and refresh_token (rotating).
// The response is the only time a token is ever shown; only hashes are stored.
export async function POST(req: Request) {
  const form = await readForm(req);
  if (!form) return oauthErrorResponse({ ok: false, status: 400, error: "invalid_request", description: "Send a form-encoded body." });
  try {
    const retry = await rateLimitHit("oauth_token", ipHashOf(req), 120, 3600);
    if (retry > 0) return oauthErrorResponse({ ok: false, status: 429, error: "slow_down", description: "Too many token requests.", retryAfter: retry });
    const grantType = form.get("grant_type");
    const result =
      grantType === "authorization_code"
        ? await exchangeCode(form)
        : grantType === "refresh_token"
          ? await refreshTokens(form)
          : ({ ok: false, status: 400, error: "unsupported_grant_type", description: "Use authorization_code or refresh_token." } as const);
    if (!result.ok) return oauthErrorResponse(result);
    const { ok: _ok, ...tokens } = result;
    void _ok;
    return oauthJson(tokens);
  } catch {
    return oauthErrorResponse({ ok: false, status: 500, error: "server_error", description: "Something went wrong" });
  }
}
export const OPTIONS = preflight;
