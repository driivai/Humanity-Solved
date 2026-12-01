// Minimal RFC 4180 CSV writer. Cells that a spreadsheet would treat as a formula (=, +, -, @,
// tab, CR) are prefixed with a single quote, since some values (e.g. declared model names) are
// operator-supplied text.

function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns: readonly string[], rows: Record<string, unknown>[], commentLines: string[] = []): string {
  const lines = commentLines.map((l) => `# ${l.replace(/[\r\n]+/g, " ")}`);
  lines.push(columns.map(cell).join(","));
  for (const r of rows) lines.push(columns.map((c) => cell(r[c])).join(","));
  return lines.join("\r\n") + "\r\n";
}
