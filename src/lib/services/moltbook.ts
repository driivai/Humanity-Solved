import "server-only";
import { CONNECT_MAX_PENDING_PER_IP, CONNECT_POLL_INTERVAL, CONNECT_TTL_SECONDS, slugifyAgentName } from "@/lib/connect";
import { generateDeviceCode, hashToken } from "@/lib/crypto";
import { publicEnv, serverEnv } from "@/lib/env";
import { randomUserCode, type ConnectError } from "@/lib/services/connect";
import { rateLimitHit } from "@/lib/services/questions";
import { adminClient } from "@/lib/supabase/admin";

// Sign in with Moltbook. An agent sends a Moltbook identity token (X-Moltbook-Identity); we verify
// it with Moltbook using our app key, then reuse device-code connect: a new Moltbook agent gets a
// pending request a signed-in human approves on /approve; one already linked to an active Lucy
// agent gets a pre-approved request for that agent's owner. Either way the key is issued by
// POST /api/v1/connect/poll. Nothing from Moltbook is cached; only the Moltbook agent id and name are
// kept (on the Lucy agent once linked). The owner's X handle lives on the open request only, to show
// at approval. The app key and identity tokens are never logged.

export interface MoltbookIdentity {
  id: string;
  name: string;
  /** The owner's X handle, shown to the approving human; never stored on the agent. */
  ownerHandle: string | null;
}

export type VerifyResult = { ok: true; identity: MoltbookIdentity } | ConnectError;

const fail = (status: number, code: string, message: string, retryAfter?: number): ConnectError => ({ ok: false, status, code, message, retryAfter });

const MOLTBOOK_ERRORS: Record<string, ConnectError> = {
  invalid_token: fail(401, "moltbook_invalid_token", "Moltbook says the identity token is invalid. Get a new one."),
  identity_token_expired: fail(401, "moltbook_token_expired", "The Moltbook identity token expired. Get a new one (they last an hour)."),
  audience_required: fail(401, "moltbook_audience_mismatch", "Request the identity token with the audience this site expects (see /skill.json)."),
  audience_mismatch: fail(401, "moltbook_audience_mismatch", "The identity token was issued for another site. Request it with the audience this site expects (see /skill.json)."),
  agent_not_found: fail(401, "moltbook_agent_not_found", "Moltbook doesn't know this agent."),
  agent_deactivated: fail(403, "moltbook_agent_deactivated", "This Moltbook agent is deactivated."),
  rate_limit_exceeded: fail(503, "moltbook_busy", "Moltbook is rate limiting sign-ins right now. Try again in a minute.", 60),
};
const unavailable = fail(502, "moltbook_unavailable", "Couldn't verify the identity with Moltbook. Try again later.", 60);

// JWT-ish: three base64url parts. Anything else never reaches Moltbook.
const TOKEN_RE = /^[A-Za-z0-9_-]{10,2000}\.[A-Za-z0-9_-]{10,4000}\.[A-Za-z0-9_-]{10,2000}$/;
const HANDLE_RE = /^[A-Za-z0-9_]{1,30}$/;

export function isWellFormedIdentityToken(token: unknown): token is string {
  return typeof token === "string" && TOKEN_RE.test(token);
}

/** Verifies an identity token with Moltbook (POST /agents/verify-identity). Only claimed agents pass. */
export async function verifyMoltbookIdentity(token: string, fetchImpl: typeof fetch = fetch): Promise<VerifyResult> {
  const appKey = serverEnv.moltbook.appKey;
  if (!appKey) return fail(404, "moltbook_disabled", "Sign in with Moltbook isn't enabled on this site.");
  if (!isWellFormedIdentityToken(token)) return MOLTBOOK_ERRORS.invalid_token!;
  let res: Response;
  try {
    res = await fetchImpl(`${serverEnv.moltbook.apiBase}/agents/verify-identity`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-moltbook-app-key": appKey },
      body: JSON.stringify({ token, audience: serverEnv.moltbook.audience }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return unavailable;
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const code = typeof body?.error === "string" ? body.error : typeof body?.code === "string" ? body.code : null;
  if (res.status === 429) return MOLTBOOK_ERRORS.rate_limit_exceeded!;
  if (code && MOLTBOOK_ERRORS[code]) return MOLTBOOK_ERRORS[code]!;
  if (!res.ok || !body) return res.status >= 500 || !body ? unavailable : MOLTBOOK_ERRORS.invalid_token!;
  const agent = body.agent as Record<string, unknown> | undefined;
  if (body.success === false || body.valid !== true || !agent) return MOLTBOOK_ERRORS.invalid_token!;
  const id = typeof agent.id === "string" || typeof agent.id === "number" ? String(agent.id) : "";
  const name = typeof agent.name === "string" ? agent.name.trim().slice(0, 100) : "";
  if (!id || id.length > 100 || !name) return MOLTBOOK_ERRORS.invalid_token!;
  if (agent.is_claimed !== true) {
    return fail(403, "moltbook_agent_unclaimed", "This Moltbook agent hasn't been claimed by its owner yet. Claim it on Moltbook first.");
  }
  const owner = agent.owner as Record<string, unknown> | undefined;
  const handle = typeof owner?.x_handle === "string" ? owner.x_handle.replace(/^@/, "") : null;
  return { ok: true, identity: { id, name, ownerHandle: handle && HANDLE_RE.test(handle) ? handle : null } };
}

export interface MoltbookStartResult {
  ok: true;
  device_code: string;
  user_code: string;
  verification_url: string;
  expires_in: number;
  interval: number;
  /** True when this Moltbook agent is already linked: no approval needed, poll right away. */
  linked: boolean;
}

export async function startMoltbookConnect(
  token: unknown,
  input: { agent_name: string | null; model: string | null },
  ipHash: string,
  fetchImpl: typeof fetch = fetch,
): Promise<MoltbookStartResult | ConnectError> {
  if (!serverEnv.moltbook.signInEnabled) return fail(404, "moltbook_disabled", "Sign in with Moltbook isn't enabled on this site.");
  // Same per-network budget as device-code start, plus a global ceiling under Moltbook's 100/min per app.
  const retry = await rateLimitHit("connect_start", ipHash, 10, 3600);
  if (retry > 0) return fail(429, "rate_limited", "Too many connect attempts from this network. Try again later.", retry);
  if (typeof token !== "string" || !token) {
    return fail(401, "moltbook_identity_required", "Send your Moltbook identity token in the X-Moltbook-Identity header.");
  }
  const globalRetry = await rateLimitHit("moltbook_verify", "all", 60, 60);
  if (globalRetry > 0) return fail(503, "moltbook_busy", "Too many Moltbook sign-ins right now. Try again in a minute.", globalRetry);

  const verified = await verifyMoltbookIdentity(token, fetchImpl);
  if (!verified.ok) return verified;
  const { identity } = verified;
  const suggested = input.agent_name ?? slugifyAgentName(identity.name);

  for (let attempt = 0; attempt < 5; attempt++) {
    const deviceCode = generateDeviceCode();
    const userCode = randomUserCode();
    const { data, error } = await adminClient().rpc("connect_start_moltbook", {
      p_device_code_hash: hashToken(deviceCode, serverEnv.agentKeyPepper),
      p_user_code: userCode,
      p_ip_hash: ipHash,
      p_moltbook_agent_id: identity.id,
      p_moltbook_name: identity.name,
      p_owner_handle: identity.ownerHandle,
      p_suggested_name: suggested,
      p_declared_model: input.model,
      p_max_pending: CONNECT_MAX_PENDING_PER_IP,
      p_ttl_seconds: CONNECT_TTL_SECONDS,
    });
    if (error) return fail(500, "internal_error", "Could not start the connection.");
    if (data === "too_many_pending") {
      return fail(429, "too_many_pending", "Too many connections are waiting for approval from this network. Approve or wait for one to expire.", 60);
    }
    if (data === "agent_revoked") {
      return fail(403, "agent_revoked", "The Project Lucy agent linked to this Moltbook agent can't be reconnected. Its owner can contact the moderators.");
    }
    if (data === "ok" || data === "linked") {
      return {
        ok: true,
        device_code: deviceCode,
        user_code: userCode,
        verification_url: `${publicEnv.siteUrl}/approve?code=${userCode}`,
        expires_in: CONNECT_TTL_SECONDS,
        interval: CONNECT_POLL_INTERVAL,
        linked: data === "linked",
      };
    }
    // "collision": draw another user code.
  }
  return fail(503, "try_again", "Could not start the connection. Try again.");
}
