export function safeUrl(url: string): string {
  const trimmed = url.trim();
  try {
    const u = new URL(trimmed);
    if ((u.protocol === "http:" || u.protocol === "https:") && /^https?:\/\//i.test(trimmed)) return u.toString();
  } catch {
    // Not an absolute URL.
  }
  return "";
}
