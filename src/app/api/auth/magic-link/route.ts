import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authCallbackUrl, authRedirectBase } from "@/lib/authRedirect";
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
import { TURNSTILE_FAILED_MESSAGE, TURNSTILE_UNAVAILABLE_MESSAGE, verifyTurnstile } from "@/lib/turnstile";

const schema = z.object({
  email: z.string().trim().max(320).email(),
  next: z.string().max(2048).optional(),
  turnstile_token: z.string().max(2048).optional(),
});
const invalidEmail = () => apiError(400, "invalid_email", "Enter the email address you want the link sent to.");
const blocked = () => apiError(422, "disposable_email", "Please use a permanent email address to sign in.");
const TOO_MANY = "Too many sign-in links requested. Please wait a while and try again.";

export async function POST(req: Request) {
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return invalidEmail();
  const { email, next, turnstile_token } = parsed.data;
  const domain = normalizeEmailDomain(email.slice(email.lastIndexOf("@") + 1));
  if (!domain) return invalidEmail();
  if (isBundledDisposableDomain(domain)) return blocked();

  try {
    const ip = clientIp(req);
    // Per IP hash and per email hash (keyed HMACs: neither value is stored).
    const byIp = await enforceLimit(WRITE_LIMITS.magicLink, identityHash(ip, serverEnv.identityHashSecret), TOO_MANY);
    if (byIp) return byIp;
    const byEmail = await enforceLimit(WRITE_LIMITS.magicLinkEmail, identityHash(`email:${email.toLowerCase()}`, serverEnv.identityHashSecret), TOO_MANY);
    if (byEmail) return byEmail;

    const human = await verifyTurnstile(turnstile_token, ip, { expectedAction: "sign_in" });
    if (!human.ok) {
      if (human.misconfigured) return apiError(503, "bot_protection_unavailable", TURNSTILE_UNAVAILABLE_MESSAGE);
      return apiError(403, "turnstile_failed", TURNSTILE_FAILED_MESSAGE);
    }

    const { data: domains, error: lookupError } = await adminClient()
      .from("blocked_email_domains")
      .select("domain")
      .in("domain", domainSuffixes(domain))
      .limit(1);
    if (lookupError) throw lookupError;
    if (domains?.length) return blocked();

    // The production site URL (or this preview's URL), never the request's Host or localhost.
    const base = authRedirectBase();
    const emailRedirectTo = authCallbackUrl(base, safeRedirectPath(next, base));
    const supabase = await serverClient();
    const { read_only_mode } = await getSiteSettings();
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo, shouldCreateUser: !read_only_mode },
    });
    if (error?.status === 429) return tooManyRequests(60, "Please wait a minute before requesting another sign-in link.");
    if (error) throw error;
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return apiError(503, "sign_in_unavailable", "We couldn't send a sign-in link right now. Please try again.");
  }
}
