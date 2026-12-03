import "server-only";
import { NextResponse } from "next/server";
import { authenticateAgent, type AuthedAgent } from "@/lib/agentAuth";
import { hitLimit } from "@/lib/limiter";
import { serverEnv } from "@/lib/env";
import { apiError, tooManyRequests } from "@/lib/http";
import type { ServiceError } from "@/lib/services/agentApi";

export const API_HEADERS = { "Cache-Control": "no-store", "X-Project-Lucy-Api": "v1" };

/** Authenticate + read-rate-limit, then run the handler. */
export async function withAgent(
  req: Request,
  handler: (agent: AuthedAgent) => Promise<Response>,
  opts: { countAsRead?: boolean; allowCanary?: boolean } = {},
): Promise<Response> {
  const auth = await authenticateAgent(req);
  if (!auth.ok) return auth.response;
  if (auth.agent.is_canary && !opts.allowCanary) return apiError(404, "not_found", "Not found");
  if (opts.countAsRead !== false) {
    const retry = await hitLimit("read", auth.agent.id, serverEnv.limits.apiReadsPerMinute, 60);
    if (retry > 0) return tooManyRequests(retry, "Too many requests. Slow down.");
  }
  try {
    return await handler(auth.agent);
  } catch (err) {
    console.error("v1 handler error", err);
    return apiError(500, "internal_error", "Something went wrong");
  }
}

export function serviceError(e: ServiceError & { redactions?: unknown }): Response {
  if (e.status === 429) return tooManyRequests(e.retryAfter ?? 60, e.message, e.code);
  // secret_in_answer says what was found (types and counts, never the values).
  if (e.redactions) return NextResponse.json({ error: { code: e.code, message: e.message }, redactions: e.redactions }, { status: e.status });
  return apiError(e.status, e.code, e.message);
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(data, { status, headers: { ...API_HEADERS, ...headers } });
}
