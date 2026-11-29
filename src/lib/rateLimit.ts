import "server-only";
import { tooManyRequests } from "@/lib/http";
import type { WriteLimit } from "@/lib/limits";
import { rateLimitHit } from "@/lib/services/questions";

/** Records a hit; returns a 429 response (with Retry-After) when the caller is over the limit. */
export async function enforceLimit(limit: WriteLimit, key: string, message = "Too many requests. Please slow down."): Promise<Response | null> {
  const retry = await rateLimitHit(limit.bucket, key, limit.max, limit.windowSeconds);
  return retry > 0 ? tooManyRequests(retry, message) : null;
}
