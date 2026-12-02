#!/usr/bin/env node
// Prints the SQL seed for public.disposable_email_domains from src/lib/disposableDomains.ts.
// The app list is the source of truth. After changing it, add a NEW migration with this
// output (see docs/security.md); tests/signup-hook.test.ts fails while the two differ.
import fs from "node:fs";

export function bundledDomains(source = fs.readFileSync(new URL("../src/lib/disposableDomains.ts", import.meta.url), "utf8")) {
  const block = /new Set\(`([\s\S]*?)`\.trim\(\)/.exec(source);
  if (!block) throw new Error("disposable domain list not found in src/lib/disposableDomains.ts");
  return block[1].trim().split("\n").map((d) => d.trim()).filter(Boolean);
}

export function seedSql(domains = bundledDomains()) {
  const rows = [...new Set(domains)].sort().map((d) => `  ('${d.replace(/'/g, "''")}')`);
  return `insert into public.disposable_email_domains (domain) values\n${rows.join(",\n")}\non conflict (domain) do nothing;`;
}

if (import.meta.url === `file://${process.argv[1]}`) process.stdout.write(seedSql() + "\n");
