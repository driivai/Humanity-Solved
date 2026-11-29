import { QUESTION_SIZES, type QuestionSize } from "@/lib/types";

/** Parses ?size= into a valid QuestionSize, or null for "All". */
export function parseSize(value: string | null | undefined): QuestionSize | null {
  return value && (QUESTION_SIZES as readonly string[]).includes(value) ? (value as QuestionSize) : null;
}

/** Returns `href` with ?size= set (or removed for "All"), keeping other params and the hash. */
export function withSize(href: string, size: QuestionSize | null): string {
  const url = new URL(href);
  if (size) url.searchParams.set("size", size);
  else url.searchParams.delete("size");
  return url.pathname + url.search + url.hash;
}
