import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { publicEnv } from "@/lib/env";
import {
  DEFAULT_RETURN,
  exchangeCode,
  fetchUserinfo,
  hasInferenceScope,
  HfOAuthError,
  OAUTH_COOKIE,
  OAUTH_COOKIE_PATH,
  verifyCallbackState,
} from "@/lib/hfOAuth";
import { saveConnection } from "@/lib/services/hfConnections";
import { getSiteSettings } from "@/lib/services/siteSettings";
import { currentUser } from "@/lib/supabase/server";

// GET /api/hosted/hf/callback?code=…&state=…  Step 2: checks state (single use, bound to the
// signed-in member, 10 minutes), exchanges the code with the PKCE verifier, requires the
// inference-api scope, and stores the tokens encrypted. Nothing here logs codes or tokens.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const jar = await cookies();
  const raw = jar.get(OAUTH_COOKIE)?.value;
  const user = await currentUser();

  const finish = (path: string, error?: string) => {
    const target = new URL(path, publicEnv.siteUrl);
    if (error) target.searchParams.set("hf_error", error);
    else target.searchParams.set("hf", "connected");
    const res = NextResponse.redirect(target);
    res.headers.set("Cache-Control", "no-store");
    // Single use: the state cookie is cleared whatever happened.
    res.cookies.set(OAUTH_COOKIE, "", { httpOnly: true, path: OAUTH_COOKIE_PATH, maxAge: 0 });
    return res;
  };

  if (!user) return finish(`/login?next=${encodeURIComponent(DEFAULT_RETURN)}`, "signed_out");
  const check = verifyCallbackState({ cookie: raw, state: url.searchParams.get("state"), userId: user.id });
  if (!check.ok) return finish(DEFAULT_RETURN, check.code);
  if (url.searchParams.get("error")) return finish(check.next, "denied"); // the member cancelled on HF
  const code = url.searchParams.get("code");
  if (!code || code.length > 2048) return finish(check.next, "missing_code");
  if ((await getSiteSettings()).read_only_mode) return finish(check.next, "read_only");

  try {
    const tokens = await exchangeCode(code, check.verifier);
    // HF echoes the granted scopes; refuse a grant without inference-api (we requested it).
    if (tokens.scope && !hasInferenceScope(tokens.scope)) return finish(check.next, "scope_missing");
    const hfUser = await fetchUserinfo(tokens.accessToken);
    await saveConnection(user.id, tokens, hfUser);
    return finish(check.next);
  } catch (err) {
    console.error(`[hf-oauth] callback failed: ${err instanceof HfOAuthError ? err.message : "unexpected error"}`);
    return finish(check.next, "exchange_failed");
  }
}
