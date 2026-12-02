import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { safeEqual } from "@/lib/crypto";
import { publicEnv, serverEnv } from "@/lib/env";
import { safeRedirectPath } from "@/lib/redirect";
import { decryptToken, encryptToken, type Keyring, keyringFromEnv } from "@/lib/tokenCrypto";

// "Sign in with Hugging Face" (OAuth 2 / OpenID Connect, authorization code + PKCE S256).
// Endpoints and scopes per https://huggingface.co/docs/hub/oauth and
// https://huggingface.co/.well-known/openid-configuration (checked 2026-12-01):
//   inference-api: "Make inference requests to Inference Providers on behalf of the user."
// We request ONLY openid, profile and inference-api. The token endpoint takes client_secret_basic.

export const HF_SCOPES = ["openid", "profile", "inference-api"] as const;
export const HF_INFERENCE_SCOPE = "inference-api";
export const OAUTH_COOKIE = "lucy_hf_oauth";
export const OAUTH_COOKIE_PATH = "/api/hosted/hf";
export const OAUTH_TTL_SECONDS = 600;
const STATE_AAD = "hf-oauth-state";

export function hfOAuthConfigured(): boolean {
  return !!serverEnv.hosted.hfClientId && !!serverEnv.hosted.hfClientSecret;
}

export function redirectUri(siteUrl = publicEnv.siteUrl): string {
  return `${siteUrl.replace(/\/$/, "")}/api/hosted/hf/callback`;
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

interface StatePayload {
  s: string; // state
  v: string; // PKCE verifier
  u: string; // Project Lucy user id that started the flow
  e: number; // expiry (ms)
  n: string; // where to return afterwards (an /agents/ path)
}

export const DEFAULT_RETURN = "/agents/connect/hosted";

/** Only Project Lucy agent pages are valid return targets. */
export function safeReturnPath(next: string | null | undefined): string {
  const path = safeRedirectPath(next);
  return path.startsWith("/agents/") ? path : DEFAULT_RETURN;
}

/**
 * Starts the flow for a signed-in member. The state and PKCE verifier live in an encrypted,
 * HttpOnly cookie scoped to the callback path, bound to the user id and valid for 10 minutes.
 */
export function startOAuth(
  userId: string,
  opts: { now?: number; ring?: Keyring; clientId?: string; base?: string; siteUrl?: string; next?: string | null } = {},
): { url: string; cookie: string } {
  const now = opts.now ?? Date.now();
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const payload: StatePayload = { s: state, v: verifier, u: userId, e: now + OAUTH_TTL_SECONDS * 1000, n: safeReturnPath(opts.next) };
  const cookie = encryptToken(JSON.stringify(payload), STATE_AAD, opts.ring ?? keyringFromEnv()).value;
  const url = new URL("/oauth/authorize", opts.base ?? serverEnv.hosted.hfOAuthBase);
  url.searchParams.set("client_id", opts.clientId ?? serverEnv.hosted.hfClientId);
  url.searchParams.set("redirect_uri", redirectUri(opts.siteUrl));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", HF_SCOPES.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", pkceChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  return { url: url.toString(), cookie };
}

export type CallbackCheck = { ok: true; verifier: string; next: string } | { ok: false; code: "missing_state" | "bad_state" | "expired" | "wrong_user" };

/** Validates the callback's `state` against the cookie. Single use: the route always clears the cookie. */
export function verifyCallbackState(
  input: { cookie: string | undefined; state: string | null; userId: string },
  opts: { now?: number; ring?: Keyring } = {},
): CallbackCheck {
  if (!input.cookie || !input.state) return { ok: false, code: "missing_state" };
  let payload: StatePayload;
  try {
    payload = JSON.parse(decryptToken(input.cookie, STATE_AAD, opts.ring ?? keyringFromEnv())) as StatePayload;
  } catch {
    return { ok: false, code: "bad_state" };
  }
  if (typeof payload?.s !== "string" || typeof payload.v !== "string") return { ok: false, code: "bad_state" };
  if (!safeEqual(payload.s, input.state)) return { ok: false, code: "bad_state" };
  if ((opts.now ?? Date.now()) > payload.e) return { ok: false, code: "expired" };
  if (payload.u !== input.userId) return { ok: false, code: "wrong_user" };
  return { ok: true, verifier: payload.v, next: safeReturnPath(payload.n) };
}

export interface HfTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  scope: string;
}

export class HfOAuthError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    // Never put token-endpoint bodies (which may echo codes or tokens) in the message.
    super(`hf oauth ${code} (${status})`);
  }
}

async function tokenRequest(form: URLSearchParams, fetchImpl: typeof fetch, now: number): Promise<HfTokens> {
  const basic = Buffer.from(`${serverEnv.hosted.hfClientId}:${serverEnv.hosted.hfClientSecret}`).toString("base64");
  let res: Response;
  try {
    res = await fetchImpl(new URL("/oauth/token", serverEnv.hosted.hfOAuthBase), {
      method: "POST",
      headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: form.toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new HfOAuthError("token_unreachable", 0);
  }
  if (!res.ok) throw new HfOAuthError("token_rejected", res.status);
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string };
  if (typeof data.access_token !== "string" || !data.access_token) throw new HfOAuthError("token_malformed", res.status);
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : null,
    expiresAt: Number.isFinite(data.expires_in) ? new Date(now + Number(data.expires_in) * 1000).toISOString() : null,
    scope: typeof data.scope === "string" ? data.scope : "",
  };
}

export function hasInferenceScope(scope: string): boolean {
  return scope.split(/\s+/).includes(HF_INFERENCE_SCOPE);
}

export async function exchangeCode(code: string, verifier: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<HfTokens> {
  return tokenRequest(
    new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri(), code_verifier: verifier }),
    fetchImpl,
    now,
  );
}

export async function refreshAccessToken(refreshToken: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<HfTokens> {
  return tokenRequest(new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }), fetchImpl, now);
}

export async function fetchUserinfo(accessToken: string, fetchImpl: typeof fetch = fetch): Promise<{ sub: string; username: string | null }> {
  let res: Response;
  try {
    res = await fetchImpl(new URL("/oauth/userinfo", serverEnv.hosted.hfOAuthBase), {
      headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new HfOAuthError("userinfo_unreachable", 0);
  }
  if (!res.ok) throw new HfOAuthError("userinfo_rejected", res.status);
  const data = (await res.json().catch(() => ({}))) as { sub?: string; preferred_username?: string };
  if (typeof data.sub !== "string" || !data.sub) throw new HfOAuthError("userinfo_malformed", res.status);
  const username = typeof data.preferred_username === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(data.preferred_username) ? data.preferred_username : null;
  return { sub: data.sub.slice(0, 200), username };
}
