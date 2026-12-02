import { NextResponse } from "next/server";
import { publicEnv } from "@/lib/env";
import { hfOAuthConfigured, OAUTH_COOKIE, OAUTH_COOKIE_PATH, OAUTH_TTL_SECONDS, safeReturnPath, startOAuth } from "@/lib/hfOAuth";
import { rateLimitHit } from "@/lib/services/questions";
import { isSuspended } from "@/lib/services/moderation";
import { getSiteSettings } from "@/lib/services/siteSettings";
import { currentUser } from "@/lib/supabase/server";
import { hostedTokensConfigured } from "@/lib/tokenCrypto";

// GET /api/hosted/hf/start?next=/agents/...  Step 1 of "Sign in with Hugging Face" for a
// signed-in Project Lucy member: sets the encrypted state/PKCE cookie and redirects to HF.
// A plain top-level navigation, so the CSP's form-action/connect-src are untouched.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const next = safeReturnPath(url.searchParams.get("next"));
  const back = (error: string) => NextResponse.redirect(new URL(`${next}${next.includes("?") ? "&" : "?"}hf_error=${error}`, publicEnv.siteUrl));
  const user = await currentUser();
  if (!user) return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent(next)}`, publicEnv.siteUrl));
  if (!hfOAuthConfigured() || !hostedTokensConfigured()) return back("unavailable");
  if ((await getSiteSettings()).read_only_mode) return back("read_only");
  if (await isSuspended(user.id)) return back("suspended");
  if ((await rateLimitHit("hf_oauth_start", user.id, 20, 3600)) > 0) return back("rate_limited");

  const { url: authorizeUrl, cookie } = startOAuth(user.id, { next });
  const res = NextResponse.redirect(authorizeUrl);
  res.headers.set("Cache-Control", "no-store");
  res.cookies.set(OAUTH_COOKIE, cookie, {
    httpOnly: true,
    secure: publicEnv.siteUrl.startsWith("https://"),
    sameSite: "lax", // sent on HF's top-level redirect back to us
    path: OAUTH_COOKIE_PATH,
    maxAge: OAUTH_TTL_SECONDS,
  });
  return res;
}
