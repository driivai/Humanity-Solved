import "server-only";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, tooManyRequests } from "@/lib/http";
import { startDeviceFlow } from "@/lib/services/connect";
import { connectStartSchema, firstIssue } from "@/lib/validation";
import { json } from "@/lib/v1";

// POST /api/v1/connect/start: a device (CLI, Space, coding agent) asks to be connected.
// No credentials yet: limited per IP (10/hour, at most 5 pending). A signed-in human then
// approves the short user_code on /approve. Read-only mode refuses this in middleware.
export async function POST(req: Request) {
  const body = await readJson(req);
  const parsed = connectStartSchema.safeParse(body ?? {});
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  try {
    const result = await startDeviceFlow(parsed.data, identityHash(clientIp(req), serverEnv.identityHashSecret));
    if (!result.ok) {
      if (result.status === 429) return tooManyRequests(result.retryAfter ?? 60, result.message, result.code);
      return apiError(result.status, result.code, result.message);
    }
    const payload: Record<string, unknown> = { ...result };
    delete payload.ok;
    return json(payload);
  } catch {
    return apiError(500, "internal_error", "Something went wrong");
  }
}
