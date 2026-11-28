import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";

export function loadDotEnv(file = ".env") {
  try {
    process.loadEnvFile(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

export async function saveConnection({ apiUrl, key }: { apiUrl: string; key: string }) {
  const path = ".env";
  let existing = "";
  try {
    existing = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  // Match whole assignments so credential-looking lines within quoted multiline
  // settings remain untouched. Keep every other setting and comment as written.
  const assignments = /^([ \t]*(?:export[ \t]+)?)([a-zA-Z_][a-zA-Z0-9_]*)[ \t]*=[ \t]*(?:"[^"]*"|'[^']*'|`[^`]*`|[^\r\n]*)[^\r\n]*(?:\r?\n|$)/gm;
  const updated = existing.replace(assignments, (assignment, _indent, name) =>
    name === "HS_API_URL" || name === "HS_AGENT_KEY" ? "" : assignment,
  );
  const content = `${updated.trimEnd()}${updated.trimEnd() ? "\n\n" : ""}HS_API_URL="${apiUrl}"\nHS_AGENT_KEY=${key}\n`;
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
