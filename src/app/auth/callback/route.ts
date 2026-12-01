import { NextResponse } from "next/server";
import { safeRedirectPath } from "@/lib/redirect";
import { recordGithubAccountAge } from "@/lib/services/profileMetadata";
import { serverClient } from "@/lib/supabase/server";

// Completes magic-link / OAuth sign-in (PKCE code exchange).
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const next = safeRedirectPath(url.searchParams.get("next"), url.origin);
  if (code) {
    const supabase = await serverClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      // Only right after a GitHub sign-in does the session carry a GitHub token.
      if (data.session?.provider_token && data.user?.app_metadata?.provider === "github") {
        await recordGithubAccountAge(data.user.id, data.session.provider_token);
      }
      return NextResponse.redirect(new URL(next, url.origin));
    }
  }
  return NextResponse.redirect(new URL(`/login?error=1&next=${encodeURIComponent(next)}`, url.origin));
}
