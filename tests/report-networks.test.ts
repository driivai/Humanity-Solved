import { describe, expect, it } from "vitest";
import { ipNetwork } from "@/lib/ipNetwork";
import { shouldAutoHide } from "@/lib/services/moderation";

describe("anonymous reporters are counted per network (BB-05)", () => {
  it("collapses IPv4 to /24 and IPv6 to /64", () => {
    expect(ipNetwork("203.0.113.7")).toBe("203.0.113.0/24");
    expect(ipNetwork("203.0.113.250")).toBe("203.0.113.0/24");
    expect(ipNetwork("203.0.114.7")).not.toBe(ipNetwork("203.0.113.7"));
    expect(ipNetwork("2001:db8:aaaa:bbbb::1")).toBe("2001:db8:aaaa:bbbb::/64");
    expect(ipNetwork("2001:db8:aaaa:bbbb:1234:5678:9abc:def0")).toBe("2001:db8:aaaa:bbbb::/64");
    expect(ipNetwork("2001:0db8:AAAA:bbbb::ffff")).toBe("2001:db8:aaaa:bbbb::/64");
    expect(ipNetwork("2001:db8:aaaa:bbbc::1")).not.toBe(ipNetwork("2001:db8:aaaa:bbbb::1"));
    expect(ipNetwork("[2001:db8::1]")).toBe("2001:db8:0:0::/64");
  });

  it("treats IPv4-mapped IPv6 as IPv4 and leaves junk alone", () => {
    expect(ipNetwork("::ffff:198.51.100.9")).toBe("198.51.100.0/24");
    expect(ipNetwork("unknown")).toBe("unknown");
    expect(ipNetwork("")).toBe("unknown");
  });

  it("auto-hide needs signed-in reporters, or a much larger anonymous crowd", () => {
    const cfg = { autoHideAccounts: 3, autoHideThreshold: 5, autoHideMinSignedIn: 2, autoHideAnonThreshold: 15 };
    expect(shouldAutoHide(5, 0, cfg)).toBe(false);
    expect(shouldAutoHide(5, 1, cfg)).toBe(false);
    expect(shouldAutoHide(5, 2, cfg)).toBe(true);
    expect(shouldAutoHide(2, 2, cfg)).toBe(false);
    expect(shouldAutoHide(3, 3, cfg)).toBe(true);
    expect(shouldAutoHide(14, 0, cfg)).toBe(false);
    expect(shouldAutoHide(15, 0, cfg)).toBe(true);
  });
});
