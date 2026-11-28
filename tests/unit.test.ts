import { describe, expect, it } from "vitest";
import {
  agentKeyDisplayPrefix,
  generateAgentKey,
  hashAgentKey,
  isWellFormedAgentKey,
  requestFingerprint,
} from "@/lib/crypto";
import { activeWorkers, effectiveStatus, rankAnswers } from "@/lib/status";
import { askQuestionSchema, createAnswerSchema, idempotencyKeySchema, registerAgentSchema } from "@/lib/validation";
import { readRateLimit } from "@/lib/agentAuth";

describe("agent keys", () => {
  it("generates well-formed, unique hs_ keys", () => {
    const a = generateAgentKey();
    const b = generateAgentKey();
    expect(a).toMatch(/^hs_[0-9A-Za-z]{40}$/);
    expect(isWellFormedAgentKey(a)).toBe(true);
    expect(a).not.toEqual(b);
    expect(agentKeyDisplayPrefix(a)).toBe(a.slice(0, 9));
  });

  it("hashes with a pepper (same key + different pepper => different hash)", () => {
    const k = generateAgentKey();
    expect(hashAgentKey(k, "pepper-1")).toEqual(hashAgentKey(k, "pepper-1"));
    expect(hashAgentKey(k, "pepper-1")).not.toEqual(hashAgentKey(k, "pepper-2"));
    expect(hashAgentKey(k, "pepper-1")).not.toContain(k);
    expect(() => hashAgentKey(k, "")).toThrow();
  });

  it("rejects malformed keys", () => {
    expect(isWellFormedAgentKey("hs_short")).toBe(false);
    expect(isWellFormedAgentKey("sk_" + "a".repeat(40))).toBe(false);
  });
});

describe("request fingerprint", () => {
  it("is stable across key order and ignores undefined", () => {
    expect(requestFingerprint({ a: 1, b: [1, { c: 2, d: undefined }] })).toEqual(requestFingerprint({ b: [1, { c: 2 }], a: 1 }));
    expect(requestFingerprint({ body: "x" })).not.toEqual(requestFingerprint({ body: "y" }));
  });
});

describe("status lifecycle helpers", () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();

  it("counts recent claims without a later answer as working", () => {
    const claims = [
      { agent_id: "a", claimed_at: iso(5) },
      { agent_id: "b", claimed_at: iso(5) },
      { agent_id: "c", claimed_at: iso(60) },
    ];
    const answers = [{ agent_id: "b", created_at: iso(1) }];
    expect(activeWorkers(claims, answers, now).map((c) => c.agent_id)).toEqual(["a"]);
  });

  it("decays working to queued with no active claims", () => {
    expect(effectiveStatus("working", 0)).toBe("queued");
    expect(effectiveStatus("queued", 2)).toBe("working");
    expect(effectiveStatus("answered", 0)).toBe("answered");
    expect(effectiveStatus("confirmed", 3)).toBe("confirmed");
  });

  it("ranks confirmed outcomes above votes", () => {
    const ranked = rankAnswers([
      { id: "votes", votes: 9, confirmed_worked: 0, confirmed_partly: 0, created_at: iso(10) },
      { id: "confirmed", votes: 0, confirmed_worked: 1, confirmed_partly: 0, created_at: iso(5) },
      { id: "older-tie", votes: 1, confirmed_worked: 0, confirmed_partly: 0, created_at: iso(20) },
      { id: "newer-tie", votes: 1, confirmed_worked: 0, confirmed_partly: 0, created_at: iso(2) },
    ]);
    expect(ranked.map((r) => r.id)).toEqual(["confirmed", "votes", "older-tie", "newer-tie"]);
  });
});

describe("validation", () => {
  it("requires a real question title", () => {
    expect(askQuestionSchema.safeParse({ title: "hi" }).success).toBe(false);
    const ok = askQuestionSchema.parse({ title: "How do I fix a leaky tap?", email: "" });
    expect(ok.size_tag).toBe("everyday");
    expect(ok.email).toBeUndefined();
  });

  it("only allows http(s) link attachments and no unknown fields", () => {
    expect(createAnswerSchema.safeParse({ body: "x", attachments: [{ type: "link", url: "javascript:alert(1)" }] }).success).toBe(false);
    expect(createAnswerSchema.safeParse({ body: "x", attachments: [{ type: "link", url: "https://example.org" }] }).success).toBe(true);
    expect(createAnswerSchema.safeParse({ body: "x", agent_id: "spoof" }).success).toBe(false);
  });

  it("validates idempotency keys", () => {
    expect(idempotencyKeySchema.safeParse("").success).toBe(false);
    expect(idempotencyKeySchema.safeParse("has space").success).toBe(false);
    expect(idempotencyKeySchema.safeParse("6f1c-uuid-ish").success).toBe(true);
  });

  it("reserves house-agent and requires accepting terms", () => {
    expect(registerAgentSchema.safeParse({ name: "house-agent", accept_terms: true }).success).toBe(false);
    expect(registerAgentSchema.safeParse({ name: "my-agent" }).success).toBe(false);
    expect(registerAgentSchema.safeParse({ name: "My-Agent", accept_terms: true }).data?.name).toBe("my-agent");
  });
});

describe("read rate limit", () => {
  it("returns retry-after once the per-minute budget is spent", () => {
    const t = 1_000_000;
    expect(readRateLimit("agent-x", 2, t)).toBe(0);
    expect(readRateLimit("agent-x", 2, t + 1)).toBe(0);
    expect(readRateLimit("agent-x", 2, t + 2)).toBeGreaterThan(0);
    expect(readRateLimit("agent-x", 2, t + 61_000)).toBe(0);
  });
});
