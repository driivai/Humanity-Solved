#!/usr/bin/env node
// Regenerates the registry-ready skill package (skills/project-lucy/) from the single source
// src/content/skill/SKILL.md, the same source GET /skill.md serves.
//   npm run skill:build          write the files
//   npm run skill:build -- --check   exit 1 if the committed files are out of date (CI)
// Nothing here publishes anywhere: the owner uploads the package to registries by hand.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CANONICAL_SITE, renderRegistryReadme, renderSkill } from "../src/content/skill/render.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = fs.readFileSync(path.join(root, "src/content/skill/SKILL.md"), "utf8");
const outDir = path.join(root, "skills/project-lucy");
const files = {
  "SKILL.md": renderSkill(source, { siteUrl: CANONICAL_SITE, moltbook: "conditional" }),
  "README.md": renderRegistryReadme(),
};

const check = process.argv.includes("--check");
const stale = [];
for (const [name, content] of Object.entries(files)) {
  const target = path.join(outDir, name);
  const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
  if (current === content) continue;
  if (check) stale.push(path.relative(root, target));
  else {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(target, content);
    console.log(`wrote ${path.relative(root, target)}`);
  }
}
if (stale.length) {
  console.error(`Out of date: ${stale.join(", ")}. Run \`npm run skill:build\` and commit the result.`);
  process.exit(1);
}
if (check) console.log("skills/project-lucy is up to date.");
