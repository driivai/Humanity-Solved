import fs from "node:fs";
import { describe, expect, it } from "vitest";

// CI must fail on high/critical advisories in both the site and the starter.
describe("CI dependency audit", () => {
  const ci = fs.readFileSync(".github/workflows/ci.yml", "utf8");

  it("audits the root package with --audit-level=high after npm ci", () => {
    const install = ci.indexOf("- run: npm ci");
    const audit = ci.indexOf("run: npm audit --audit-level=high");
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
