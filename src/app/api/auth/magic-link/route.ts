import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { identityHash } from "@/lib/crypto";
import { domainSuffixes, isBundledDisposableDomain, normalizeEmailDomain } from "@/lib/disposableDomains";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, tooManyRequests } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { safeRedirectPath } from "@/lib/redirect";
import { getSiteSettings } from "@/lib/services/siteSettings";
import { adminClient } from "@/lib/supabase/admin";
import { serverClient } from "@/lib/supabase/server";

const schema = z.object({
  email: z.string().trim().max(320).email(),
  next: z.string().max(2048).optional(),
});
const invalidEmail = () => apiError(400, "invalid_email", "Enter the email address you want the link sent to.");
const blocked = () => apiError(422, "disposable_email", "Please use a permanent email address to sign in.");

export async function POST(req: Request) {
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return invalidEmail();
  const { email, next } = parsed.data;
  const domain = normalizeEmailDomain(email.slice(email.lastIndexOf("@") + 1));
  if (!domain) return invalidEmail();
  if (isBundledDisposableDomain(domain)) return blocked();

  try {
    const limit = await enforceLimit(WRITE_LIMITS.magicLink, identityHash(clientIp(req), serverEnv.identityHashSecret));
    if (limit) return limit;
    const { data: domains, error: lookupError } = await adminClient()
      .from("blocked_email_domains")
      .select("domain")
      .in("domain", domainSuffixes(domain))
      .limit(1);
    if (lookupError) throw lookupError;
    if (domains?.length) return blocked();

    const callback = new URL("/auth/callback", req.url);
    callback.searchParams.set("next", safeRedirectPath(next, callback.origin));
    const supabase = await serverClient();
    const { read_only_mode } = await getSiteSettings();
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: callback.href, shouldCreateUser: !read_only_mode },
    });
    if (error?.status === 429) return tooManyRequests(60, "Please wait a minute before requesting another sign-in link.");
    if (error) throw error;
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return apiError(503, "sign_in_unavailable", "We couldn't send a sign-in link right now. Please try again.");
  }
}
