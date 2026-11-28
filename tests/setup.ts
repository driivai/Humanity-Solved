import { loadEnvConfig } from "@next/env";
import fs from "node:fs";
import path from "node:path";

// Next.js skips .env.local when NODE_ENV=test; load .env.test.local/.env.test first,
// then fall back to .env.local for anything still missing (local dev convenience).
loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
const local = path.join(process.cwd(), ".env.local");
if (fs.existsSync(local)) {
  for (const line of fs.readFileSync(local, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!.replace(/^"(.*)"$/, "$1");
  }
}
// Tests must never call real model providers or GitHub.
process.env.HOUSE_AGENT_ENABLED = "false";
process.env.GITHUB_MIRROR_ENABLED = "false";
