import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Fails if any client component ("use client") can reach, through static or
// dynamic imports, a module marked `import "server-only"` (env.ts, Supabase
// admin client, services, ...). `import type` is ignored (erased at compile time).

type Files = Record<string, string>;
const EXTS = [".ts", ".tsx", "/index.ts", "/index.tsx"];

function resolveImport(from: string, spec: string, files: Files): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.posix.join("src", spec.slice(2));
  else if (spec.startsWith(".")) base = path.posix.join(path.posix.dirname(from), spec);
  else return null; // package import
  if (files[base] !== undefined) return base;
  for (const ext of EXTS) if (files[base + ext] !== undefined) return base + ext;
  return null;
}

function importsOf(file: string, files: Files): string[] {
  const src = files[file]!;
  const specs = new Set<string>();
  const patterns = [
    /^\s*import\s+(?!type\s)(?:[^'";]*?\s+from\s+)?["']([^"']+)["']/gm,
    /^\s*export\s+(?!type\s)[^'";]*?\s+from\s+["']([^"']+)["']/gm,
    /import\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) for (const m of src.matchAll(re)) specs.add(m[1]!);
  return [...specs].map((s) => resolveImport(file, s, files)).filter((x): x is string => !!x);
}

const isClient = (src: string) => /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*["']use client["']/.test(src);
const isServerOnly = (src: string) => /^\s*import\s+["']server-only["']/m.test(src);
// "use server" modules (Server Actions) are a boundary: client imports become RPC references.
const isServerActions = (src: string) => /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*["']use server["']/.test(src);

export function findClientServerOnlyViolations(files: Files): string[][] {
  const violations: string[][] = [];
  for (const entry of Object.keys(files).filter((f) => isClient(files[f]!))) {
    const seen = new Map<string, string | null>([[entry, null]]);
    const queue = [entry];
    while (queue.length) {
      const cur = queue.shift()!;
      if (cur !== entry && isServerOnly(files[cur]!)) {
        const chain = [cur];
        for (let p = seen.get(cur); p; p = seen.get(p)) chain.unshift(p);
        violations.push(chain);
        continue;
      }
      if (cur !== entry && isServerActions(files[cur]!)) continue;
      for (const dep of importsOf(cur, files)) {
        if (!seen.has(dep)) {
          seen.set(dep, cur);
          queue.push(dep);
        }
      }
    }
  }
  return violations;
}

function readSrc(): Files {
  const out: Files = {};
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.posix.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name)) out[p] = fs.readFileSync(p, "utf8");
    }
  };
  walk("src");
  return out;
}

describe("client components never import server-only modules", () => {
  it("the detector catches a direct and a transitive violation (self-test)", () => {
    const fake: Files = {
      "src/lib/env.ts": 'import "server-only";\nexport const s = 1;',
      "src/lib/helper.ts": 'import { s } from "@/lib/env";\nexport const h = s;',
      "src/lib/types.ts": "export type T = number;",
      "src/components/A.tsx": '"use client";\nimport { s } from "@/lib/env";',
      "src/components/B.tsx": '"use client";\nimport { h } from "../lib/helper";',
      "src/components/C.tsx": '"use client";\nimport type { s } from "@/lib/env";\nimport type { T } from "@/lib/types";',
      "src/app/actions.ts": '"use server";\nimport { s } from "@/lib/env";\nexport async function act() { return s; }',
      "src/components/D.tsx": '"use client";\nimport { act } from "@/app/actions";',
    };
    const v = findClientServerOnlyViolations(fake);
    expect(v).toContainEqual(["src/components/A.tsx", "src/lib/env.ts"]);
    expect(v).toContainEqual(["src/components/B.tsx", "src/lib/helper.ts", "src/lib/env.ts"]);
    expect(v.some((c) => c[0] === "src/components/C.tsx")).toBe(false); // type-only imports are fine
    expect(v.some((c) => c[0] === "src/components/D.tsx")).toBe(false); // Server Actions are a boundary
  });

  it("env.ts and the Supabase admin/server clients are marked server-only", () => {
    const files = readSrc();
    for (const f of ["src/lib/env.ts", "src/lib/supabase/admin.ts", "src/lib/supabase/server.ts", "src/lib/turnstile.ts", "src/lib/limiter.ts"]) {
      expect(isServerOnly(files[f]!), f).toBe(true);
    }
    expect(isServerOnly(files["src/lib/public-env.ts"]!)).toBe(false);
  });

  it("no client component reaches a server-only module in src/", () => {
    const violations = findClientServerOnlyViolations(readSrc());
    expect(violations.map((c) => c.join(" -> "))).toEqual([]);
  });
});
