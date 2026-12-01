import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { mergeEnv, parseEnv, upsertEnvFile } from "../src/envfile.js";
import { ensureGitignored, isIgnored } from "../src/gitignore.js";
import { KEY, tmpDir } from "./helpers.js";

const mode = (file: string) => fs.statSync(file).mode & 0o777;

test("creates the env file with mode 0600", () => {
  const file = path.join(tmpDir(), ".env");
  upsertEnvFile(file, { LUCY_AGENT_KEY: KEY, LUCY_API_URL: "https://lucy.test" });
  assert.equal(mode(file), 0o600);
  assert.deepEqual(parseEnv(fs.readFileSync(file, "utf8")), { LUCY_AGENT_KEY: KEY, LUCY_API_URL: "https://lucy.test" });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [".env"]); // no temp file left behind
});

test("an existing file keeps its other lines and is tightened to 0600", () => {
  const file = path.join(tmpDir(), ".env");
  fs.writeFileSync(file, "# my settings\nOPENROUTER_API_KEY=sk-or-abc\n\nFOO=bar baz\n", { mode: 0o644 });
  fs.chmodSync(file, 0o644);
  upsertEnvFile(file, { LUCY_AGENT_KEY: KEY, LUCY_API_URL: "https://lucy.test" });
  assert.equal(mode(file), 0o600);
  assert.equal(fs.readFileSync(file, "utf8"), `# my settings\nOPENROUTER_API_KEY=sk-or-abc\n\nFOO=bar baz\nLUCY_AGENT_KEY=${KEY}\nLUCY_API_URL=https://lucy.test\n`);
});

test("an existing LUCY_AGENT_KEY is replaced in place, never duplicated", () => {
  const file = path.join(tmpDir(), ".env");
  const old = `lucy_${"0".repeat(40)}`;
  fs.writeFileSync(file, `A=1\nLUCY_AGENT_KEY=${old}\nLUCY_API_URL=http://localhost:3000\nB=2\nexport LUCY_AGENT_KEY="${old}"\n`);
  upsertEnvFile(file, { LUCY_AGENT_KEY: KEY, LUCY_API_URL: "https://lucy.test" });
  const text = fs.readFileSync(file, "utf8");
  assert.equal(text, `A=1\nLUCY_AGENT_KEY=${KEY}\nLUCY_API_URL=https://lucy.test\nB=2\n`);
  assert.ok(!text.includes(old));
  assert.equal(mode(file), 0o600);
});

test("refuses values that would inject extra lines", () => {
  const file = path.join(tmpDir(), ".env");
  assert.throws(() => upsertEnvFile(file, { LUCY_API_URL: "https://x.test\nEVIL=1" }));
  assert.ok(!fs.existsSync(file));
});

test("mergeEnv: existing environment variables win over the file", () => {
  const file = path.join(tmpDir(), ".env");
  fs.writeFileSync(file, "A=file\nB='quoted'\n");
  assert.deepEqual(mergeEnv(file, { A: "env", C: undefined }), { A: "env", B: "quoted" });
  assert.deepEqual(mergeEnv(path.join(tmpDir(), "missing"), { A: "env" }), { A: "env" });
});

test(".gitignore is created, appended once, and never duplicated", () => {
  const dir = tmpDir();
  const env = path.join(dir, ".env");
  assert.equal(ensureGitignored(env), "created");
  assert.equal(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), ".env\n");
  assert.equal(ensureGitignored(env), "present");
  assert.equal(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), ".env\n");

  const dir2 = tmpDir();
  fs.writeFileSync(path.join(dir2, ".gitignore"), "node_modules\ndist"); // no trailing newline
  assert.equal(ensureGitignored(path.join(dir2, "agent.env")), "appended");
  assert.equal(ensureGitignored(path.join(dir2, "agent.env")), "present");
  assert.equal(fs.readFileSync(path.join(dir2, ".gitignore"), "utf8"), "node_modules\ndist\nagent.env\n");
});

test("isIgnored understands the common patterns", () => {
  assert.equal(isIgnored("/.env\n", ".env"), true);
  assert.equal(isIgnored(".env*\n", ".env"), true);
  assert.equal(isIgnored("*.env\n", "agent.env"), true);
  assert.equal(isIgnored("# .env\n", ".env"), false);
  assert.equal(isIgnored(".env\n!.env\n", ".env"), false);
  assert.equal(isIgnored(".env.example\nconfig/.env\n", ".env"), false);
});
