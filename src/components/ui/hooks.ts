"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

const QUERY = "(prefers-reduced-motion: reduce)";

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.(QUERY).matches;
}

/** Live value of prefers-reduced-motion (false during SSR). */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia?.(QUERY);
      m?.addEventListener?.("change", cb);
      return () => m?.removeEventListener?.("change", cb);
    },
    prefersReducedMotion,
    () => false,
  );
}

/**
 * Throttled polite announcements for live regions: at most one message per
 * `minGapMs`; messages arriving in between are merged into the next one.
 * Render `message` inside an element with aria-live="polite".
 */
export function useThrottledAnnouncer(minGapMs = 10000) {
  const [message, setMessage] = useState("");
  const last = useRef(0);
  const queue = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    timer.current = null;
    const q = queue.current;
    queue.current = [];
    if (q.length === 0) return;
    last.current = Date.now();
    setMessage(q.length === 1 ? q[0]! : `${q.length} updates. Latest: ${q[q.length - 1]}`);
  }, []);

  const announce = useCallback(
    (msg: string) => {
      queue.current.push(msg);
      if (timer.current) return;
      const wait = Math.max(0, last.current + minGapMs - Date.now());
      timer.current = setTimeout(flush, wait);
    },
    [flush, minGapMs],
  );

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return { message, announce };
}

type VTDocument = Document & { startViewTransition?: (cb: () => void | Promise<void>) => { finished: Promise<void> } };

/** Runs `update` inside a View Transition when supported and motion is allowed. */
export function withViewTransition(update: () => void | Promise<void>): Promise<void> {
  const d = document as VTDocument;
  if (!d.startViewTransition || prefersReducedMotion()) {
    return Promise.resolve(update());
  }
  try {
    return d.startViewTransition(update).finished.catch(() => undefined);
  } catch {
    return Promise.resolve(update());
  }
}
