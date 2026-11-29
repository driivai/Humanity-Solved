import { describe, expect, it } from "vitest";
import { safeRedirectPath } from "@/lib/redirect";

describe("safeRedirectPath (open-redirect protection)", () => {
  const origin = "https://lucy.example";

  it.each([
    ["/\\evil.com"],
    ["/%5Cevil.com"],
    ["/%5cevil.com"],
    ["/\t/evil.com"],
    ["/\n/evil.com"],
    ["/%09/evil.com"],
    ["//evil.com"],
    ["/%2F/evil.com"],
    ["/%2fevil.com"],
    ["https://evil.com"],
    ["http:evil.com"],
    ["javascript:alert(1)"],
    ["JaVaScRiPt:alert(1)"],
    ["data:text/html,<script>alert(1)</script>"],
    ["evil.com"],
    [""],
    ["\\\\evil.com"],
  ])("rejects %j", (next) => {
    expect(safeRedirectPath(next, origin)).toBe("/");
  });

  it("rejects null, undefined and oversized values", () => {
    expect(safeRedirectPath(null, origin)).toBe("/");
    expect(safeRedirectPath(undefined, origin)).toBe("/");
    expect(safeRedirectPath("/" + "a".repeat(3000), origin)).toBe("/");
  });

  it("keeps normal same-origin paths with query and hash", () => {
    expect(safeRedirectPath("/q/123", origin)).toBe("/q/123");
    expect(safeRedirectPath("/q/123?from=ask#answer-1", origin)).toBe("/q/123?from=ask#answer-1");
    expect(safeRedirectPath("/agents/connect", origin)).toBe("/agents/connect");
    expect(safeRedirectPath("/settings")).toBe("/settings"); // default base
  });

  it("normalizes dot segments but stays on the same origin", () => {
    expect(safeRedirectPath("/a/../q/1", origin)).toBe("/q/1");
  });
});

describe("/auth/callback uses the shared check", async () => {
  const { GET } = await import("@/app/auth/callback/route");
  const callback = async (next: string) => {
    const res = await GET(new Request(`https://lucy.example/auth/callback?next=${encodeURIComponent(next)}`));
    return new URL(res.headers.get("location")!);
  };

  it.each([["/\\evil.com"], ["/%5Cevil.com"], ["/\t/evil.com"], ["//evil.com"], ["https://evil.com"], ["javascript:alert(1)"]])(
    "never redirects off-site for next=%j",
    async (next) => {
      const loc = await callback(next);
      expect(loc.origin).toBe("https://lucy.example");
      expect(loc.pathname).toBe("/login");
      expect(loc.searchParams.get("next")).toBe("/");
    },
  );

  it("preserves a normal next path", async () => {
    const loc = await callback("/q/123");
    expect(loc.origin).toBe("https://lucy.example");
    expect(loc.searchParams.get("next")).toBe("/q/123");
  });
});
