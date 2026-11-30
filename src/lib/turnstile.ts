import "server-only";

// Cloudflare Turnstile server-side verification.
// Without TURNSTILE_SECRET_KEY, verification is skipped with a warning in local dev
// and Vercel preview, but FAILS CLOSED in production (VERCEL_ENV=production):
// asks and notify-me are rejected with 503 until the secret is configured.

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileResult =
  | { ok: true; skipped: boolean }
  | { ok: false; reason: string; misconfigured?: boolean };

export function isProductionDeploy(vercelEnv = process.env.VERCEL_ENV): boolean {
  return vercelEnv === "production";
}

let warned = false;

export async function verifyTurnstile(
  token: string | undefined | null,
  remoteIp: string | null,
  opts: { secret?: string; fetchImpl?: typeof fetch; vercelEnv?: string; expectedAction?: string } = {},
): Promise<TurnstileResult> {
  const secret = opts.secret ?? process.env.TURNSTILE_SECRET_KEY ?? "";
  if (!secret && isProductionDeploy(opts.vercelEnv ?? process.env.VERCEL_ENV)) {
    console.error("[turnstile] TURNSTILE_SECRET_KEY is not set in production: rejecting the request (bot protection is required).");
    return { ok: false, reason: "secret-missing", misconfigured: true };
  }
  if (!secret) {
    if (!warned) {
      console.warn("[turnstile] TURNSTILE_SECRET_KEY not set: skipping bot verification (fine for local dev, not for production).");
      warned = true;
    }
    return { ok: true, skipped: true };
  }
  if (!token || token.length > 2048) return { ok: false, reason: "missing-input-response" };
  const form = new URLSearchParams({ secret, response: token });
  if (remoteIp && remoteIp !== "unknown") form.set("remoteip", remoteIp);
  try {
    const res = await (opts.fetchImpl ?? fetch)(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json()) as { success?: boolean; action?: string; "error-codes"?: string[] };
    if (data.success) {
      if (opts.expectedAction && data.action !== opts.expectedAction) return { ok: false, reason: "action-mismatch" };
      return { ok: true, skipped: false };
    }
    return { ok: false, reason: (data["error-codes"] ?? ["failed"]).join(",") };
  } catch {
    // Fail closed: if we can't verify, don't let the request through.
    return { ok: false, reason: "verification-unavailable" };
  }
}

export const TURNSTILE_FAILED_MESSAGE = "We couldn't verify you're human. Please complete the check and try again.";
export const TURNSTILE_UNAVAILABLE_MESSAGE =
  "Posting is temporarily unavailable while bot protection is being configured. Please try again later.";
