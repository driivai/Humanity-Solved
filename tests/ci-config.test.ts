import fs from "node:fs";
import { describe, expect, it } from "vitest";

// CI must fail on high/critical advisories in both the site and the starter.
describe("CI dependency audit", () => {
  const ci = fs.readFileSync(".github/workflows/ci.yml", "utf8");

  it("audits the root production package with --audit-level=high after npm ci", () => {
    const install = ci.indexOf("- run: npm ci");
    const audit = ci.indexOf("run: npm audit --omit=dev --audit-level=high");
    expect(install).toBeGreaterThan(-1);
    expect(audit).toBeGreaterThan(install);
  });

  it("audits the starter package too", () => {
    expect(ci).toMatch(/working-directory: starter\s+run: npm audit --audit-level=high/);
    expect(ci).toMatch(/working-directory: starter\s+run: npm ci/);
  });

  it("keeps Next's bundled PostCSS on a patched release (GHSA-qx2v-qp2m-jg93 and related)", () => {
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    expect(pkg.overrides?.next?.postcss).toMatch(/^\^8\.5\.(3[4-9]|[4-9]\d)/);
  });
});

// Supabase binds fixed ports inside Linux's ephemeral range; without a reservation, an outbound
// connection made during `supabase start` can grab one and the DB container fails to bind.
describe("CI Supabase startup", () => {
  const ci = fs.readFileSync(".github/workflows/ci.yml", "utf8");
  const config = fs.readFileSync("supabase/config.jsonc", "utf8");

  it("reserves every local Supabase port before anything opens connections", () => {
    const m = /ip_local_reserved_ports=(\d+)-(\d+)/.exec(ci);
    expect(m, "reservation step").not.toBeNull();
    const [lo, hi] = [Number(m![1]), Number(m![2])];
    const ports = [...config.matchAll(/"port"\s*:\s*(\d+)/g)].map((x) => Number(x[1])).filter((p) => p >= 32768 && p <= 60999);
    expect(ports.length).toBeGreaterThan(3);
    expect(ports.filter((p) => p < lo || p > hi), "ports outside the reserved block").toEqual([]);
    const reserve = ci.indexOf("ip_local_reserved_ports");
    expect(reserve).toBeLessThan(ci.indexOf("- run: npm ci"));
    expect(reserve).toBeLessThan(ci.indexOf("supabase@"));
  });
});
