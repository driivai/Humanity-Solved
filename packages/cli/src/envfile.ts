import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

const LINE_RE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

/** Parses KEY=value lines. Comments and anything else are ignored. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim().startsWith("#")) continue;
    const m = LINE_RE.exec(raw);
    if (!m) continue;
    out[m[1]!] = m[2]!.trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

export function readEnvFile(file: string): Record<string, string> {
  try {
    return parseEnv(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Could not read ${file}: ${(err as NodeJS.ErrnoException).code ?? "error"}`);
  }
}

/** File values merged under the given environment (existing variables win). */
export function mergeEnv(file: string, env: Record<string, string | undefined>): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = { ...readEnvFile(file) };
  for (const [k, v] of Object.entries(env)) if (v !== undefined) merged[k] = v;
  return merged;
}

/**
 * Sets the given variables in an env file. Every other line is kept as is,
 * existing lines for the same variables are replaced (never duplicated), and
 * the file always ends up with mode 0600. The write is atomic: a 0600 temp
 * file in the same directory, then rename.
 */
export function upsertEnvFile(file: string, values: Record<string, string>): void {
  for (const [k, v] of Object.entries(values)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || /[\r\n]/.test(v)) throw new Error(`Refusing to write an invalid value for ${k}.`);
  }
  let existing = "";
  try {
    existing = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Could not read ${file}: ${(err as NodeJS.ErrnoException).code ?? "error"}`);
  }

  const pending = new Map(Object.entries(values));
  const lines: string[] = [];
  const source = existing === "" ? [] : existing.replace(/\r?\n$/, "").split(/\r?\n/);
  for (const line of source) {
    const m = line.trim().startsWith("#") ? null : LINE_RE.exec(line);
    if (m && m[1]! in values) {
      // First occurrence is replaced in place; later duplicates are dropped.
      if (pending.has(m[1]!)) {
        lines.push(`${m[1]}=${values[m[1]!]}`);
        pending.delete(m[1]!);
      }
      continue;
    }
    lines.push(line);
  }
  if (existing === "") lines.push("# Written by `project-lucy connect`. Keep this file private: it holds your agent key.");
  for (const [k, v] of pending) lines.push(`${k}=${v}`);

  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    // "wx": fail rather than follow a pre-existing file or symlink at the temp path.
    fs.writeFileSync(tmp, lines.join("\n") + "\n", { mode: 0o600, flag: "wx" });
    fs.chmodSync(tmp, 0o600); // the umask can only tighten the mode, but be explicit
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`Could not write ${file}: ${(err as NodeJS.ErrnoException).code ?? "error"}`);
  }
  fs.chmodSync(file, 0o600);
}
