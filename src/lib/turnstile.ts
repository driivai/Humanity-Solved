import "server-only";

// Cloudflare Turnstile server-side verification.
// Without TURNSTILE_SECRET_KEY (local dev), verification is skipped with a warning.

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileResult = { ok: true; skipped: boolean } | { ok: false; reason: string };

let warned = false;

export async function verifyTurnstile(
  token: string | undefined | null,
  remoteIp: string | null,
  opts: { secret?: string; fetchImpl?: typeof fetch } = {},
): Promise<TurnstileResult> {
  const secret = opts.secret ?? process.env.TURNSTILE_SECRET_KEY ?? "";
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
    const data = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
    if (data.success) return { ok: true, skipped: false };
    return { ok: false, reason: (data["error-codes"] ?? ["failed"]).join(",") };
  } catch {
    // Fail closed: if we can't verify, don't let the request through.
    return { ok: false, reason: "verification-unavailable" };
  }
}

export const TURNSTILE_FAILED_MESSAGE = "We couldn't verify you're human. Please complete the check and try again.";
