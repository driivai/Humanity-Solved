import "server-only";
import { rateLimitHit } from "@/lib/services/questions";

// Shared rate limiter for hot paths (agent API reads). Uses Upstash Redis when
// UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN are set (fixed window, one
// round trip), otherwise the Postgres sliding-window limiter (rate_limit_hit).
// Either way the limit is shared across all server instances.

export interface UpstashConfig {
  url: string;
  token: string;
}

export function upstashFromEnv(): UpstashConfig | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

/** Returns 0 if allowed, otherwise seconds until the window resets. */
export async function upstashHit(
  cfg: UpstashConfig,
  bucket: string,
  key: string,
  max: number,
  windowSeconds: number,
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const windowStart = Math.floor(Date.now() / 1000 / windowSeconds);
  const redisKey = `lucy:rl:${bucket}:${key}:${windowStart}`;
  const res = await fetchImpl(`${cfg.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
    body: JSON.stringify([
      ["INCR", redisKey],
      ["EXPIRE", redisKey, String(windowSeconds), "NX"],
      ["TTL", redisKey],
    ]),
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`upstash ${res.status}`);
  const [incr, , ttl] = (await res.json()) as { result?: number; error?: string }[];
  const count = Number(incr?.result ?? 0);
  if (count <= max) return 0;
  const left = Number(ttl?.result ?? -1);
  return left > 0 ? left : windowSeconds;
}

export async function hitLimit(bucket: string, key: string, max: number, windowSeconds: number): Promise<number> {
  const upstash = upstashFromEnv();
  if (upstash) {
    try {
      return await upstashHit(upstash, bucket, key, max, windowSeconds);
    } catch (err) {
      console.error("upstash limiter failed, falling back to Postgres", err);
    }
  }
  return rateLimitHit(bucket, key, max, windowSeconds);
}
