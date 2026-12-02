import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// AES-256-GCM for hosted-agent OAuth tokens at rest. Each value gets a fresh 96-bit IV and is
// bound to its row with additional authenticated data (AAD), so ciphertext copied to another
// row fails to decrypt. Keys are versioned for rotation:
//   HOSTED_TOKEN_ENC_KEY           current key: 32 bytes, base64 or hex
//   HOSTED_TOKEN_ENC_KEY_VERSION   its version number (default 1)
//   HOSTED_TOKEN_ENC_KEYS_OLD      previous keys still able to decrypt, "version:key,version:key"
// To rotate: move the current key into HOSTED_TOKEN_ENC_KEYS_OLD, set a new key and bump the
// version. The agent-jobs sweep re-encrypts rows still on an old version; once none are left,
// drop the old key.

export interface Keyring {
  current: { version: number; key: Buffer };
  old: Map<number, Buffer>;
}

export class TokenCryptoError extends Error {}

const FORMAT = /^v(\d{1,4})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{22})$/;

export function parseKey(raw: string): Buffer {
  const value = raw.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(value) ? Buffer.from(value, "hex") : Buffer.from(value, "base64");
  if (key.length !== 32) throw new TokenCryptoError("HOSTED_TOKEN_ENC_KEY must be 32 bytes (base64 or 64 hex characters)");
  return key;
}

export function keyringFromEnv(env: Record<string, string | undefined> = process.env): Keyring {
  const raw = env.HOSTED_TOKEN_ENC_KEY;
  if (!raw) throw new TokenCryptoError("HOSTED_TOKEN_ENC_KEY is not set");
  const version = Number(env.HOSTED_TOKEN_ENC_KEY_VERSION || "1");
  if (!Number.isInteger(version) || version < 1 || version > 1000) throw new TokenCryptoError("HOSTED_TOKEN_ENC_KEY_VERSION must be 1-1000");
  const old = new Map<number, Buffer>();
  for (const part of (env.HOSTED_TOKEN_ENC_KEYS_OLD ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const idx = part.indexOf(":");
    const v = Number(part.slice(0, idx));
    if (idx < 1 || !Number.isInteger(v) || v === version) throw new TokenCryptoError("HOSTED_TOKEN_ENC_KEYS_OLD entries look like 1:<key>");
    old.set(v, parseKey(part.slice(idx + 1)));
  }
  return { current: { version, key: parseKey(raw) }, old };
}

export function hostedTokensConfigured(env: Record<string, string | undefined> = process.env): boolean {
  try {
    keyringFromEnv(env);
    return true;
  } catch {
    return false;
  }
}

/** `v<version>.<iv>.<ciphertext>.<tag>` (base64url parts). */
export function encryptToken(plaintext: string, aad: string, ring: Keyring = keyringFromEnv()): { value: string; version: number } {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", ring.current.key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const b = (x: Buffer) => x.toString("base64url");
  return { value: `v${ring.current.version}.${b(iv)}.${b(ct)}.${b(tag)}`, version: ring.current.version };
}

export function encryptedVersion(value: string): number | null {
  const m = FORMAT.exec(value);
  return m ? Number(m[1]) : null;
}

export function decryptToken(value: string, aad: string, ring: Keyring = keyringFromEnv()): string {
  const m = FORMAT.exec(value);
  if (!m) throw new TokenCryptoError("malformed ciphertext");
  const version = Number(m[1]);
  const key = version === ring.current.version ? ring.current.key : ring.old.get(version);
  if (!key) throw new TokenCryptoError(`no key for version ${version}`);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(m[2]!, "base64url"));
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(Buffer.from(m[4]!, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(m[3]!, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    // Never include the ciphertext, key or plaintext in the error.
    throw new TokenCryptoError("decryption failed");
  }
}

/** Re-encrypts with the current key when the value is on an older version (key rotation). */
export function reencryptIfStale(value: string, aad: string, ring: Keyring = keyringFromEnv()): { value: string; version: number } | null {
  if (encryptedVersion(value) === ring.current.version) return null;
  return encryptToken(decryptToken(value, aad, ring), aad, ring);
}
