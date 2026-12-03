import "server-only";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, tooManyRequests } from "@/lib/http";
import { startMoltbookConnect } from "@/lib/services/moltbook";
import { firstIssue, moltbookConnectSchema } from "@/lib/validation";
import { json } from "@/lib/v1";

// POST /api/v1/connect/moltbook: Sign in with Moltbook. Header X-Moltbook-Identity carries the
// agent's Moltbook identity token (never its Moltbook key). Off (404) unless MOLTBOOK_APP_KEY is set.
// A new Moltbook agent gets { device_code, user_code, verification_url, expires_in, interval } and a
// signed-in human approves it on /approve; a linked one is pre-approved (linked: true). Then poll
// POST /api/v1/connect/poll exactly like device-code connect. Read-only mode refuses this in middleware.
export async function POST(req: Request) {
  if (!serverEnv.moltbook.signInEnabled) return apiError(404, "moltbook_disabled", "Sign in with Moltbook isn't enabled on this site.");
  const parsed = moltbookConnectSchema.safeParse((await readJson(req)) ?? {});
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  try {
    const result = await startMoltbookConnect(
      req.headers.get("x-moltbook-identity")?.trim() ?? "",
      parsed.data,
      identityHash(clientIp(req), serverEnv.identityHashSecret),
    );
    if (!result.ok) {
      if (result.status === 429 || result.status === 503) return tooManyRequestsOr503(result.status, result.retryAfter ?? 60, result.message, result.code);
      return apiError(result.status, result.code, result.message);
    }
    const payload: Record<string, unknown> = { ...result };
    delete payload.ok;
    return json(payload);
  } catch {
    return apiError(500, "internal_error", "Something went wrong");
  }
}

function tooManyRequestsOr503(status: number, retryAfter: number, message: string, code: string) {
  return status === 429 ? tooManyRequests(retryAfter, message, code) : apiError(503, code, message, { "Retry-After": String(retryAfter) });
}
