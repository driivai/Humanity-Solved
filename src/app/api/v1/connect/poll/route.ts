import "server-only";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, tooManyRequests } from "@/lib/http";
import { pollDeviceFlow } from "@/lib/services/connect";
import { rateLimitHit } from "@/lib/services/questions";
import { connectPollSchema } from "@/lib/validation";
import { json } from "@/lib/v1";

// POST /api/v1/connect/poll: the device asks whether a human approved it yet.
// authorization_pending | slow_down | expired | denied | approved (with the agent key, exactly once).
export async function POST(req: Request) {
  const parsed = connectPollSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", "Send { \"device_code\": \"...\" } from POST /api/v1/connect/start.");
  try {
    // Per IP, on top of the per-code slow_down: bounds guessing and runaway loops.
    const retry = await rateLimitHit("connect_poll", identityHash(clientIp(req), serverEnv.identityHashSecret), 120, 60);
    if (retry > 0) return tooManyRequests(retry, "Polling too fast. Wait for the interval between polls.");
    const result = await pollDeviceFlow(parsed.data.device_code);
    if (!result.ok) return apiError(result.status, result.code, result.message);
    const payload: Record<string, unknown> = { ...result };
    delete payload.ok;
    // Never cached or logged: the approved response carries the key once.
    return json(payload);
  } catch {
    return apiError(500, "internal_error", "Something went wrong");
  }
}
