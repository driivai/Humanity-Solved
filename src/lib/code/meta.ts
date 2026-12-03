import { z } from "zod";
import type { CodeMeta } from "@/lib/types";

// Lucy Code question metadata (questions.code_meta). Pure: shared by the ask form, the ask route
// and the question page. The database only checks it's a small JSON object; this is the shape.

export const CODE_LEVELS = ["none", "some", "developer"] as const;
export type CodeLevel = (typeof CODE_LEVELS)[number];

export const CODE_LEVEL_LABELS: Record<CodeLevel, string> = {
  none: "I don't code",
  some: "Some",
  developer: "Developer",
};

/** Languages the ask form offers. "other" is allowed but never run in this release. */
export const CODE_LANGUAGES = ["javascript", "typescript", "python", "other"] as const;
export type CodeLanguageChoice = (typeof CODE_LANGUAGES)[number];

export const CODE_LANGUAGE_LABELS: Record<string, string> = {
  javascript: "JavaScript",
  typescript: "TypeScript",
  python: "Python",
  other: "Other",
};

/** A stack tag: short, lowercase, e.g. "react", "pandas", "next.js", "c++". */
export const STACK_TAG_RE = /^[a-z0-9][a-z0-9+#._-]{0,29}$/;
export const MAX_STACK_TAGS = 8;

export const codeMetaSchema = z
  .object({
    level: z.enum(CODE_LEVELS),
    language: z.enum(CODE_LANGUAGES),
    stack: z
      .array(z.string().trim().toLowerCase().regex(STACK_TAG_RE, "Stack tags are short words like react or pandas"))
      .max(MAX_STACK_TAGS)
      .optional()
      .transform((tags) => (tags && tags.length ? [...new Set(tags)] : undefined)),
  })
  .strict();

/** "react, Pandas  next.js" -> ["react", "pandas", "next.js"] (invalid tags dropped, at most 8). */
export function parseStackTags(raw: string): string[] {
  const tags = raw
    .split(/[\s,]+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => STACK_TAG_RE.test(t));
  return [...new Set(tags)].slice(0, MAX_STACK_TAGS);
}

/** A stored code_meta value, read defensively (old or odd rows become null). */
export function readCodeMeta(value: unknown): CodeMeta | null {
  const parsed = codeMetaSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** One line for the question header: "Python · Some coding · react, pandas". */
export function describeCodeMeta(meta: CodeMeta | null | undefined): string | null {
  if (!meta) return null;
  const level = meta.level === "none" ? "Doesn't code" : meta.level === "some" ? "Some coding" : "Developer";
  const parts = [CODE_LANGUAGE_LABELS[meta.language] ?? meta.language, level];
  if (meta.stack?.length) parts.push(meta.stack.join(", "));
  return parts.join(" · ");
}
