import { after } from "next/server";

/**
 * Schedule work after the response is sent. Falls back to fire-and-forget when
 * called outside a Next.js request scope (e.g. unit tests, scripts).
 */
export function runAfter(fn: () => Promise<unknown> | unknown): void {
  const safe = async () => {
    try {
      await fn();
    } catch (err) {
      console.error("background task failed", err);
    }
  };
  try {
    after(safe);
  } catch {
    void safe();
  }
}
