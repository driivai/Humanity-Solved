import fs from "node:fs";
import path from "node:path";

function patternMatches(pattern: string, name: string): boolean {
  let p = pattern.trim();
  if (!p || p.startsWith("#") || p.startsWith("!")) return false;
  if (p.startsWith("/")) p = p.slice(1);
  if (p.includes("/")) return false; // directory or nested patterns: not our file
  const re = new RegExp(`^${p.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
  return re.test(name);
}

/** True when a .gitignore body already ignores a file of this name in its own directory. */
export function isIgnored(gitignore: string, name: string): boolean {
  let ignored = false;
  for (const raw of gitignore.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("!") && patternMatches(line.slice(1), name)) ignored = false;
    else if (patternMatches(line, name)) ignored = true;
  }
  return ignored;
}

/**
 * Makes sure the env file's directory has a .gitignore that covers the env
 * file: creates it, appends one line, or leaves it alone.
 */
export function ensureGitignored(envFile: string): "created" | "appended" | "present" {
  const name = path.basename(envFile);
  const file = path.join(path.dirname(envFile), ".gitignore");
  let body: string | null = null;
  try {
    body = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Could not read ${file}: ${(err as NodeJS.ErrnoException).code ?? "error"}`);
  }
  if (body === null) {
    fs.writeFileSync(file, `${name}\n`);
    return "created";
  }
  if (isIgnored(body, name)) return "present";
  fs.appendFileSync(file, `${body === "" || body.endsWith("\n") ? "" : "\n"}${name}\n`);
  return "appended";
}
