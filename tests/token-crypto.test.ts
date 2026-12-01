import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptToken, encryptedVersion, encryptToken, keyringFromEnv, reencryptIfStale, TokenCryptoError, type Keyring } from "@/lib/tokenCrypto";

const k1 = randomBytes(32);
const k2 = randomBytes(32);
const ring1: Keyring = { current: { version: 1, key: k1 }, old: new Map() };
const ring2: Keyring = { current: { version: 2, key: k2 }, old: new Map([[1, k1]]) };
const SECRET = "hf_oauth_super_secret_token_value";

describe("hosted token encryption (AES-256-GCM)", () => {
  it("round-trips, uses a random IV and never contains the plaintext", () => {
    const a = encryptToken(SECRET, "hf:user:access", ring1);
    const b = encryptToken(SECRET, "hf:user:access", ring1);
    expect(a.value).not.toBe(b.value);
    expect(a.value).not.toContain(SECRET);
    expect(a.value.startsWith("v1.")).toBe(true);
    expect(a.version).toBe(1);
    expect(decryptToken(a.value, "hf:user:access", ring1)).toBe(SECRET);
  });

  it("is bound to its row (AAD) and detects tampering", () => {
    const { value } = encryptToken(SECRET, "hf:user-a:access", ring1);
    expect(() => decryptToken(value, "hf:user-b:access", ring1)).toThrow(TokenCryptoError);
    expect(() => decryptToken(value, "hf:user-a:refresh", ring1)).toThrow(TokenCryptoError);
    const parts = value.split(".");
    parts[2] = Buffer.from("tampered").toString("base64url");
    expect(() => decryptToken(parts.join("."), "hf:user-a:access", ring1)).toThrow("decryption failed");
    expect(() => decryptToken("not-ciphertext", "x", ring1)).toThrow("malformed ciphertext");
  });

  it("errors never include the plaintext or ciphertext", () => {
    const { value } = encryptToken(SECRET, "a", ring1);
    try {
      decryptToken(value, "b", ring1);
      throw new Error("expected failure");
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(SECRET);
      expect(String((e as Error).message)).not.toContain(value);
    }
  });

  it("rotation: old versions still decrypt, re-encryption moves them to the current key", () => {
    const old = encryptToken(SECRET, "aad", ring1);
    expect(decryptToken(old.value, "aad", ring2)).toBe(SECRET);
    const moved = reencryptIfStale(old.value, "aad", ring2)!;
    expect(moved.version).toBe(2);
    expect(encryptedVersion(moved.value)).toBe(2);
    expect(decryptToken(moved.value, "aad", ring2)).toBe(SECRET);
    expect(reencryptIfStale(moved.value, "aad", ring2)).toBeNull(); // already current
    // Once the old key is dropped, version-1 ciphertext can't be read.
    expect(() => decryptToken(old.value, "aad", { current: ring2.current, old: new Map() })).toThrow("no key for version 1");
  });

  it("reads the keyring from env and rejects bad keys", () => {
    const env = {
      HOSTED_TOKEN_ENC_KEY: k2.toString("base64"),
      HOSTED_TOKEN_ENC_KEY_VERSION: "2",
      HOSTED_TOKEN_ENC_KEYS_OLD: `1:${k1.toString("hex")}`,
    };
    const ring = keyringFromEnv(env);
    expect(ring.current.version).toBe(2);
    expect(ring.old.get(1)!.equals(k1)).toBe(true);
    expect(() => keyringFromEnv({})).toThrow("HOSTED_TOKEN_ENC_KEY is not set");
    expect(() => keyringFromEnv({ HOSTED_TOKEN_ENC_KEY: "c2hvcnQ=" })).toThrow("32 bytes");
    expect(() => keyringFromEnv({ ...env, HOSTED_TOKEN_ENC_KEYS_OLD: `2:${k1.toString("hex")}` })).toThrow();
  });
});
