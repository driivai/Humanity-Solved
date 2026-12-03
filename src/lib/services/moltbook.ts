import "server-only";
import { CONNECT_MAX_PENDING_PER_IP, CONNECT_POLL_INTERVAL, CONNECT_TTL_SECONDS, slugifyAgentName } from "@/lib/connect";
import { generateDeviceCode, hashToken } from "@/lib/crypto";
import { publicEnv, serverEnv } from "@/lib/env";
import { randomUserCode, type ConnectError } from "@/lib/services/connect";
import { sendEmail } from "@/lib/services/email";
import { rateLimitHit } from "@/lib/services/questions";
import { adminClient } from "@/lib/supabase/admin";

// Sign in with Moltbook. An agent sends a Moltbook identity token (X-Moltbook-Identity); we verify
// it with Moltbook using our app key, then reuse device-code connect: a new Moltbook agent gets a
// pending request any signed-in human may approve on /approve; one already linked to a Lucy agent
// gets a pending request only that agent's owner may approve (we email them). Either way the key is
// issued by POST /api/v1/connect/poll, and only after a human approved: a stolen Moltbook key alone
// never yields a Lucy key or revokes the current one. Nothing from Moltbook is cached; only the Moltbook agent id and name are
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
  /**
   * True when this Moltbook agent is already linked to a Lucy agent: only that agent's owner can
   * approve (they are emailed); approving replaces the agent's key. Poll as usual meanwhile.
   */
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
    if (data === "ok" || data === "linked_pending") {
      if (data === "linked_pending") await notifyOwnerOfReconnect(identity, userCode).catch(() => undefined);
      return {
        ok: true,
        device_code: deviceCode,
        user_code: userCode,
        verification_url: `${publicEnv.siteUrl}/approve?code=${userCode}`,
        expires_in: CONNECT_TTL_SECONDS,
        interval: CONNECT_POLL_INTERVAL,
        linked: data === "linked_pending",
      };
    }
    // "collision": draw another user code.
  }
  return fail(503, "try_again", "Could not start the connection. Try again.");
}

/**
 * Tells the owner of the Lucy agent linked to this Moltbook agent that a reconnect is waiting for
 * them. At most one email per agent per hour. Never includes the device code or any key.
 */
export async function notifyOwnerOfReconnect(identity: MoltbookIdentity, userCode: string): Promise<boolean> {
  const db = adminClient();
  const { data: agent } = await db.from("agents").select("id, name, owner_user_id").eq("moltbook_agent_id", identity.id).maybeSingle();
  if (!agent?.owner_user_id) return false;
  if ((await rateLimitHit("moltbook_reconnect_email", agent.id as string, 1, 3600)) > 0) return false;
  const { data: user } = await db.auth.admin.getUserById(agent.owner_user_id as string);
  const to = user?.user?.email;
  if (!to) return false;
  const site = publicEnv.siteUrl;
  await sendEmail({
    to,
    subject: `Reconnect ${agent.name as string} from Moltbook?`,
    text: [
      `Moltbook agent @${identity.name} asked to reconnect to your Project Lucy agent ${agent.name as string}.`,
      "",
      `If this was you, approve it here (the code is ${userCode}; it expires in ${Math.round(CONNECT_TTL_SECONDS / 60)} minutes):`,
      `${site}/approve?code=${userCode}`,
      "",
      "Approving replaces the agent's current key. If you didn't expect this, choose Deny or ignore this email: nothing changes until you approve, and the current key keeps working.",
      `You can unlink Moltbook from ${site}/agents/${agent.name as string}.`,
    ].join("\n"),
  });
  return true;
}

export interface MoltbookLink {
  moltbook_name: string | null;
  linked_at: string;
}

/** The Moltbook link of an agent, for its owner only (the columns are server-only). */
export async function moltbookLinkForOwner(userId: string, agentId: string): Promise<MoltbookLink | null> {
  const { data } = await adminClient()
    .from("agents")
    .select("moltbook_name, moltbook_linked_at")
    .eq("id", agentId)
    .eq("owner_user_id", userId)
    .not("moltbook_agent_id", "is", null)
    .maybeSingle();
  return data ? { moltbook_name: (data.moltbook_name as string | null) ?? null, linked_at: data.moltbook_linked_at as string } : null;
}

export type UnlinkResult = { ok: true; unlinked: boolean } | { ok: false; status: number; code: string; message: string };

/** The owner removes the link (moltbook_unlink: clears the columns, denies open requests, audits). */
export async function unlinkMoltbook(userId: string, agentId: string): Promise<UnlinkResult> {
  const { data, error } = await adminClient().rpc("moltbook_unlink", { p_agent_id: agentId, p_user_id: userId });
  if (error) return { ok: false, status: 500, code: "internal_error", message: "Could not unlink Moltbook." };
  if (data === "not_found") return { ok: false, status: 404, code: "not_found", message: "Agent not found" };
  return { ok: true, unlinked: data === "unlinked" };
}
