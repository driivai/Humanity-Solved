import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const doc = fs.readFileSync("docs/security.md", "utf8");

function routeFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.posix.join(dir, e.name);
    return e.isDirectory() ? routeFiles(p) : e.name === "route.ts" ? [p] : [];
  });
}

describe("docs/security.md", () => {
  it("says how to report a vulnerability", () => {
    expect(doc).toContain("security@project-lucy.com");
  });

  it("has the Supabase and Vercel launch checklists", () => {
    for (const item of ["Rate Limits", "OTP", "disable every provider", "Attack Challenge Mode", "Firewall", "/api/questions"]) {
      expect(doc, item).toContain(item);
    }
  });

  it("lists every write route in the rate-limit table", () => {
    const writes = routeFiles("src/app/api").filter((f) => /export (async function|const) (POST|PATCH|PUT|DELETE)\b/.test(fs.readFileSync(f, "utf8")));
    expect(writes.length).toBeGreaterThan(15);
    const missing = writes
      .map((f) => "/" + path.posix.dirname(f).replace(/^src\/app\//, "").replace(/\[([^\]]+)\]/g, "{$1}"))
      .filter((route) => !route.startsWith("/api/internal") && !doc.includes(route));
    expect(missing).toEqual([]);
  });
});
