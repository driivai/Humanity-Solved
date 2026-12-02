import "server-only";
import { NextResponse } from "next/server";
import { identityHash } from "@/lib/crypto";
import { API_CSP } from "@/lib/csp";
import { serverEnv } from "@/lib/env";
import { clientIp } from "@/lib/http";
import type { OAuthError } from "@/lib/services/oauth";

// Shared response plumbing for the OAuth and MCP endpoints. They are called by other origins
// (assistants, inspectors) and never use cookies, so CORS is open; tokens are never cacheable.

export const OAUTH_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
};
const BASE = { ...OAUTH_CORS, "Content-Security-Policy": API_CSP, "X-Content-Type-Options": "nosniff" };
const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };

export const preflight = () => new Response(null, { status: 204, headers: BASE });

export function oauthJson(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(data, { status, headers: { ...BASE, ...NO_STORE, ...headers } });
}

export function metadataJson(data: unknown) {
  return NextResponse.json(data, { headers: { ...BASE, "Cache-Control": "public, max-age=300" } });
}

export function oauthErrorResponse(e: OAuthError) {
  return oauthJson({ error: e.error, error_description: e.description }, e.status, e.retryAfter ? { "Retry-After": String(Math.max(1, Math.ceil(e.retryAfter))) } : {});
}

export const ipHashOf = (req: Request) => identityHash(clientIp(req), serverEnv.identityHashSecret);

const FORM_LIMIT = 16 * 1024;

/** Reads a small application/x-www-form-urlencoded (or JSON) body. Null when missing or oversized. */
export async function readForm(req: Request): Promise<URLSearchParams | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > FORM_LIMIT) return null;
  const text = await req.text().catch(() => null);
  if (text === null || text.length > FORM_LIMIT) return null;
  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    try {
      const obj = JSON.parse(text) as Record<string, unknown>;
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(obj ?? {})) if (typeof v === "string") params.set(k, v);
      return params;
    } catch {
      return null;
    }
  }
  return new URLSearchParams(text);
}
