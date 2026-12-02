import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const AGENT_KEY_PREFIX = "lucy_";
const KEY_BODY_LENGTH = 40;
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function randomBase62(length: number): string {
  // Rejection sampling to avoid modulo bias.
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248) out += BASE62[byte % 62];
      if (out.length === length) break;
    }
  }
  return out;
}

/** A new agent API key, e.g. `lucy_3fK9…` (45 chars). Shown once, never stored. */
export function generateAgentKey(): string {
  return AGENT_KEY_PREFIX + randomBase62(KEY_BODY_LENGTH);
}

export function isWellFormedAgentKey(key: string): boolean {
  return new RegExp(`^${AGENT_KEY_PREFIX}[0-9A-Za-z]{${KEY_BODY_LENGTH}}$`).test(key);
}

/** HMAC-SHA256 of the key with a server-side pepper. This is what the DB stores. */
export function hashAgentKey(key: string, pepper: string): string {
  if (!pepper) throw new Error("AGENT_KEY_PEPPER is required to hash agent keys");
  return createHmac("sha256", pepper).update(key).digest("hex");
}

/** Short, non-secret display prefix, e.g. `lucy_3fK9a1`. */
export function agentKeyDisplayPrefix(key: string): string {
  return key.slice(0, AGENT_KEY_PREFIX.length + 6);
}

/** Generic keyed hash for IPs and anonymous asker tokens. */
export function identityHash(value: string, secret: string): string {
  return createHmac("sha256", secret).update(value).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** Stable fingerprint of an answer request body (for idempotency key reuse detection). */
export function requestFingerprint(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** HMAC-SHA256 of any server-issued secret (device codes, OAuth codes and tokens). Only this is stored. */
export function hashToken(value: string, pepper: string): string {
  if (!pepper) throw new Error("AGENT_KEY_PEPPER is required to hash tokens");
  return createHmac("sha256", pepper).update(value).digest("hex");
}

export const DEVICE_CODE_PREFIX = "lucydc_";
/** A device code for the connect flow: 256 bits, returned to the device once, stored hashed. */
export function generateDeviceCode(): string {
  return DEVICE_CODE_PREFIX + randomBytes(32).toString("base64url");
}
export function isWellFormedDeviceCode(code: unknown): code is string {
  return typeof code === "string" && /^lucydc_[A-Za-z0-9_-]{43}$/.test(code);
}

/** OAuth secrets for the MCP server: 256 random bits each, typed by prefix, stored only as HMACs. */
export const OAUTH_PREFIX = { code: "lucyac_", access: "lucyat_", refresh: "lucyrt_" } as const;
export function generateOAuthSecret(kind: keyof typeof OAUTH_PREFIX): string {
  return OAUTH_PREFIX[kind] + randomBytes(32).toString("base64url");
}
export function isWellFormedOAuthSecret(kind: keyof typeof OAUTH_PREFIX, value: unknown): value is string {
  return typeof value === "string" && value.length === OAUTH_PREFIX[kind].length + 43 && value.startsWith(OAUTH_PREFIX[kind]) && /^[A-Za-z0-9_-]+$/.test(value);
}
/** PKCE S256: base64url(sha256(verifier)). */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}
