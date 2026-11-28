import { describe, expect, it, vi } from "vitest";
import { TURNSTILE_VERIFY_URL, verifyTurnstile } from "@/lib/turnstile";

const reply = (data: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

describe("Turnstile verification (mocked Cloudflare)", () => {
  it("accepts a valid token and sends secret, token and IP to siteverify", async () => {
    const fetchImpl = reply({ success: true });
    expect(await verifyTurnstile("tok-123", "203.0.113.7", { secret: "s3cret", fetchImpl })).toEqual({ ok: true, skipped: false });
    const [url, init] = (fetchImpl as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!;
    expect(url).toBe(TURNSTILE_VERIFY_URL);
    const body = new URLSearchParams(String(init.body));
    expect(body.get("secret")).toBe("s3cret");
    expect(body.get("response")).toBe("tok-123");
    expect(body.get("remoteip")).toBe("203.0.113.7");
  });

  it("rejects an invalid token with Cloudflare's error codes", async () => {
    const r = await verifyTurnstile("bad", null, { secret: "s", fetchImpl: reply({ success: false, "error-codes": ["invalid-input-response"] }) });
    expect(r).toEqual({ ok: false, reason: "invalid-input-response" });
  });

  it("rejects a missing token without calling Cloudflare", async () => {
    const fetchImpl = reply({ success: true });
    expect(await verifyTurnstile(undefined, null, { secret: "s", fetchImpl })).toEqual({ ok: false, reason: "missing-input-response" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("fails closed when Cloudflare is unreachable", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    expect(await verifyTurnstile("tok", null, { secret: "s", fetchImpl })).toEqual({ ok: false, reason: "verification-unavailable" });
  });

  it("skips verification (with a warning) when no secret is configured", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = reply({ success: false });
    expect(await verifyTurnstile(undefined, null, { secret: "", fetchImpl })).toEqual({ ok: true, skipped: true });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
