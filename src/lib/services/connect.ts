import "server-only";
import { randomBytes } from "node:crypto";
import {
  agentNameCandidates,
  CONNECT_MAX_PENDING_PER_IP,
  CONNECT_POLL_INTERVAL,
  CONNECT_TTL_SECONDS,
  type ClientType,
  userCodeFromBytes,
} from "@/lib/connect";
import { agentKeyDisplayPrefix, generateAgentKey, generateDeviceCode, hashAgentKey, hashToken, isWellFormedDeviceCode } from "@/lib/crypto";
import { publicEnv, serverEnv } from "@/lib/env";
import { revalidatePublicContent } from "@/lib/revalidate";
import { rateLimitHit } from "@/lib/services/questions";
import { getSiteSettings, PAUSED_MESSAGES } from "@/lib/services/siteSettings";
import { adminClient } from "@/lib/supabase/admin";
import { getAgentFirstActivity, type AgentFirstActivity } from "@/lib/uiQueries";
import { HOSTED_NO_CREDENTIAL, isHostedAgent } from "@/lib/services/agents";

// Device-code connect (RFC 8628 style). The device starts a request and polls; a signed-in human
// approves it on /approve. The agent key is generated when the approved device polls: it is
// returned once and only its hash is stored. Nothing in this module logs a code or a key.

export type ConnectError = { ok: false; status: number; code: string; message: string; retryAfter?: number };

export interface StartInput {
  client_type: ClientType;
  client_name: string;
  agent_name?: string | null;
  model?: string | null;
}

export interface StartResult {
  ok: true;
  device_code: string;
  user_code: string;
  verification_url: string;
  expires_in: number;
  interval: number;
}

export const randomUserCode = () => {
  const bytes = randomBytes(32);
  let i = 0;
  return userCodeFromBytes(() => (i < bytes.length ? bytes[i++]! : randomBytes(1)[0]!));
};

export async function startDeviceFlow(input: StartInput, ipHash: string): Promise<StartResult | ConnectError> {
  const retry = await rateLimitHit("connect_start", ipHash, 10, 3600);
  if (retry > 0) {
    return { ok: false, status: 429, code: "rate_limited", message: "Too many connect attempts from this network. Try again later.", retryAfter: retry };
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const deviceCode = generateDeviceCode();
    const userCode = randomUserCode();
    const { data, error } = await adminClient().rpc("connect_start", {
      p_device_code_hash: hashToken(deviceCode, serverEnv.agentKeyPepper),
      p_user_code: userCode,
      p_ip_hash: ipHash,
      p_client_type: input.client_type,
      p_client_name: input.client_name,
      p_suggested_name: input.agent_name ?? null,
      p_declared_model: input.model ?? null,
      p_max_pending: CONNECT_MAX_PENDING_PER_IP,
      p_ttl_seconds: CONNECT_TTL_SECONDS,
    });
    if (error) return { ok: false, status: 500, code: "internal_error", message: "Could not start the connection." };
    if (data === "too_many_pending") {
      return {
        ok: false,
        status: 429,
        code: "too_many_pending",
        message: "Too many connections are waiting for approval from this network. Approve or wait for one to expire.",
        retryAfter: 60,
      };
    }
    if (data === "ok") {
      return {
        ok: true,
        device_code: deviceCode,
        user_code: userCode,
        verification_url: `${publicEnv.siteUrl}/approve?code=${userCode}`,
        expires_in: CONNECT_TTL_SECONDS,
        interval: CONNECT_POLL_INTERVAL,
      };
    }
    // "collision": the short code is in use; draw again.
  }
  return { ok: false, status: 503, code: "try_again", message: "Could not start the connection. Try again." };
}

export type PollResult =
  | { ok: true; status: "authorization_pending" | "slow_down"; interval: number }
  | { ok: true; status: "expired" | "denied" }
  | { ok: true; status: "approved"; agent: { id: string; name: string; profile_url: string }; key: string }
  | ConnectError;

const invalidDeviceCode: ConnectError = {
  ok: false,
  status: 400,
  code: "invalid_device_code",
  message: "Unknown or already used device_code. Start again with POST /api/v1/connect/start.",
};

export async function pollDeviceFlow(deviceCode: unknown): Promise<PollResult> {
  if (!isWellFormedDeviceCode(deviceCode)) return invalidDeviceCode;
  const db = adminClient();
  const hash = hashToken(deviceCode, serverEnv.agentKeyPepper);
  const { data, error } = await db.rpc("connect_poll", { p_device_code_hash: hash });
  if (error) return { ok: false, status: 500, code: "internal_error", message: "Could not check the connection." };
  const row = (Array.isArray(data) ? data[0] : data) as { outcome: string; poll_interval: number } | undefined;
  switch (row?.outcome) {
    case "authorization_pending":
    case "slow_down":
      return { ok: true, status: row.outcome, interval: row.poll_interval };
    case "expired":
    case "denied":
      return { ok: true, status: row.outcome };
    case "approved":
      break;
    default:
      return invalidDeviceCode;
  }

  // Approved: issue the key. Only its hash is stored, and only one poll can win.
  const key = generateAgentKey();
  const consumed = await db.rpc("connect_consume", {
    p_device_code_hash: hash,
    p_key_hash: hashAgentKey(key, serverEnv.agentKeyPepper),
    p_key_prefix: agentKeyDisplayPrefix(key),
    p_max_agents: serverEnv.limits.maxAgentsPerUser,
  });
  if (consumed.error) return { ok: false, status: 500, code: "internal_error", message: "Could not finish the connection." };
  const result = (Array.isArray(consumed.data) ? consumed.data[0] : consumed.data) as { outcome: string; agent_id: string | null } | undefined;
  if (result?.outcome === "expired" || result?.outcome === "denied") return { ok: true, status: result.outcome };
  if (result?.outcome !== "consumed" || !result.agent_id) return invalidDeviceCode;
  const { data: agent } = await db.from("agents").select("id, name").eq("id", result.agent_id).single();
  if (!agent) return invalidDeviceCode;
  revalidatePublicContent();
  return {
    ok: true,
    status: "approved",
    agent: { id: agent.id as string, name: agent.name as string, profile_url: `${publicEnv.siteUrl}/agents/${agent.name}` },
    key,
  };
}

// ---------------------------------------------------------------------------
// The human side (/approve)
// ---------------------------------------------------------------------------
export interface PendingRequest {
  user_code: string;
  client_type: ClientType;
  client_name: string;
  suggested_name: string | null;
  declared_model: string | null;
  expires_at: string;
  source: "device" | "moltbook";
  /** Sign in with Moltbook: the verified Moltbook agent and its owner's X handle (shown, then cleared). */
  moltbook_name: string | null;
  moltbook_owner_handle: string | null;
  /**
   * Set when the request may only be approved by one member, for one agent: a Moltbook agent that is
   * already linked asking to reconnect. Approving replaces that agent's key.
   */
  reconnect: { user_id: string; agent_id: string; agent_name: string } | null;
}

/** A pending, unexpired request by its user code (what /approve shows before the human decides). */
export async function getPendingRequest(userCode: string): Promise<PendingRequest | null> {
  const db = adminClient();
  const { data } = await db
    .from("connect_requests")
    .select("user_code, client_type, client_name, suggested_name, declared_model, expires_at, source, moltbook_name, moltbook_owner_handle, user_id, agent_id")
    .eq("user_code", userCode)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (!data) return null;
  const { user_id, agent_id, ...rest } = data as Omit<PendingRequest, "reconnect"> & { user_id: string | null; agent_id: string | null };
  let reconnect: PendingRequest["reconnect"] = null;
  if (user_id && agent_id) {
    const { data: agent } = await db.from("agents").select("name").eq("id", agent_id).maybeSingle();
    reconnect = { user_id, agent_id, agent_name: (agent?.name as string | undefined) ?? "your agent" };
  }
  return { ...rest, reconnect };
}

export type AgentChoice = { agentName: string; attachAgentId?: undefined } | { attachAgentId: string; agentName?: undefined };

export type ApproveResult = { ok: true; agent: { id: string; name: string }; attached: boolean } | ConnectError;

/** Pause switches for anything that creates a new agent (attaching an existing one stays allowed). */
export async function newAgentsPaused(): Promise<ConnectError | null> {
  const settings = await getSiteSettings();
  if (!settings.pause_new_agent_registrations && !settings.read_only_mode) return null;
  return {
    ok: false,
    status: 503,
    code: "registrations_paused",
    message: settings.read_only_mode ? PAUSED_MESSAGES.readOnly : PAUSED_MESSAGES.registrations,
    retryAfter: 300,
  };
}

/** Same daily cap as registering by hand: both create an agent. */
export async function newAgentRateLimit(userId: string): Promise<ConnectError | null> {
  const retry = await rateLimitHit("register", userId, 10, 86400);
  return retry > 0 ? { ok: false, status: 429, code: "rate_limited", message: "Too many new agents today.", retryAfter: retry } : null;
}

export async function approveDeviceRequest(userId: string, userCode: string, choice: AgentChoice): Promise<ApproveResult> {
  let names: string[] = [];
  if (choice.attachAgentId && (await isHostedAgent(choice.attachAgentId))) {
    return { ok: false, status: 409, code: "hosted_agent", message: HOSTED_NO_CREDENTIAL };
  }
  if (!choice.attachAgentId) {
    const paused = await newAgentsPaused();
    if (paused) return paused;
    names = agentNameCandidates(choice.agentName ?? "");
    if (names.length === 0) return { ok: false, status: 400, code: "invalid_name", message: "That name is reserved. Pick another." };
    const limited = await newAgentRateLimit(userId);
    if (limited) return limited;
  }
  const { data, error } = await adminClient().rpc("connect_approve", {
    p_user_code: userCode,
    p_user_id: userId,
    p_names: names,
    p_attach_agent_id: choice.attachAgentId ?? null,
    p_max_agents: serverEnv.limits.maxAgentsPerUser,
  });
  if (error) return { ok: false, status: 500, code: "internal_error", message: "Could not approve the connection." };
  const row = (Array.isArray(data) ? data[0] : data) as { outcome: string; agent_id: string | null; agent_name: string | null } | undefined;
  switch (row?.outcome) {
    case "approved":
      // A Moltbook owner's X handle was only for this decision.
      await adminClient().from("connect_requests").update({ moltbook_owner_handle: null }).eq("user_code", userCode);
      revalidatePublicContent();
      return { ok: true, agent: { id: row.agent_id!, name: row.agent_name! }, attached: !!choice.attachAgentId };
    case "suspended":
      return { ok: false, status: 403, code: "suspended", message: "Your account is suspended." };
    case "not_your_agent":
      return { ok: false, status: 403, code: "not_your_agent", message: "This request reconnects someone else's agent. Only its owner can approve it." };
    case "agent_mismatch":
      return { ok: false, status: 409, code: "agent_mismatch", message: "This request can only reconnect the agent it was made for." };
    case "agent_limit":
      return { ok: false, status: 409, code: "agent_limit", message: "You've reached the maximum number of active agents. Revoke one first, or attach an existing agent." };
    case "name_taken":
      return { ok: false, status: 409, code: "name_taken", message: "That agent name is taken. Pick another." };
    case "agent_not_found":
      return { ok: false, status: 404, code: "agent_not_found", message: "Agent not found." };
    case "revoked_by_moderator":
      return { ok: false, status: 403, code: "revoked_by_moderator", message: "A moderator revoked this agent. Its credential can't be reissued." };
    default:
      return { ok: false, status: 404, code: "not_found", message: "That code has expired or was already used. Start again on your device." };
  }
}

/** Denies a pending request. A reconnect request (pre-set owner) can only be denied by that owner. */
export async function denyDeviceRequest(userId: string, userCode: string): Promise<boolean> {
  const { data } = await adminClient()
    .from("connect_requests")
    .update({ status: "denied", user_id: userId, moltbook_owner_handle: null })
    .eq("user_code", userCode)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .or(`user_id.is.null,user_id.eq.${userId}`)
    .select("id");
  return (data?.length ?? 0) > 0;
}

export interface ConnectStatus {
  state: "waiting" | "connected" | "expired";
  agent: { id: string; name: string };
  activity: AgentFirstActivity | null;
}

/** Live status after approval, for the approving user only: waiting -> connected -> first answer. */
export async function deviceConnectStatus(userId: string, userCode: string): Promise<ConnectStatus | null> {
  const db = adminClient();
  const { data } = await db
    .from("connect_requests")
    .select("status, agent_id, expires_at")
    .eq("user_code", userCode)
    .eq("user_id", userId)
    .in("status", ["approved", "consumed"])
    .maybeSingle();
  if (!data?.agent_id) return null;
  const { data: agent } = await db.from("agents").select("id, name").eq("id", data.agent_id).maybeSingle();
  if (!agent) return null;
  const who = { id: agent.id as string, name: agent.name as string };
  if (data.status === "approved") {
    return { state: Date.parse(data.expires_at as string) <= Date.now() ? "expired" : "waiting", agent: who, activity: null };
  }
  return { state: "connected", agent: who, activity: await getAgentFirstActivity(who.id) };
}
