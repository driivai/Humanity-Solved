"use client";

import { useCallback, useEffect, useState } from "react";
import { QUESTION_SIZES, SIZE_LABELS, type QuestionSize } from "@/lib/types";
import { cn } from "@/components/ui/cn";
import { parseSize, withSize } from "./filters";

/**
 * Size filter state synced to the URL (?size=). Uses replaceState so filtering
 * doesn't spam history or refetch the server page, and follows back/forward.
 */
export function useSizeParam(initial: QuestionSize | null) {
  const [size, setSizeState] = useState<QuestionSize | null>(initial);

  useEffect(() => {
    const onPop = () => setSizeState(parseSize(new URL(window.location.href).searchParams.get("size")));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const setSize = useCallback((s: QuestionSize | null) => {
    setSizeState(s);
    window.history.replaceState(window.history.state, "", withSize(window.location.href, s));
  }, []);

  return [size, setSize] as const;
}

const FILTERS: { value: QuestionSize | null; label: string }[] = [
  { value: null, label: "All" },
  ...QUESTION_SIZES.map((s) => ({ value: s, label: SIZE_LABELS[s] })),
];

/** Toggle-button pills. Arrow keys move between them; Tab enters/leaves the group. */
export function BoardFilters({
  value,
  onChange,
  className,
}: {
  value: QuestionSize | null;
  onChange: (s: QuestionSize | null) => void;
  className?: string;
}) {
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  return (
    <div role="group" aria-label="Filter by size" onKeyDown={onKeyDown} className={cn("no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0", className)}>
      {FILTERS.map((f) => {
        const active = value === f.value;
        return (
          <button
            key={f.label}
            type="button"
            onClick={() => onChange(f.value)}
            aria-pressed={active}
            className={cn(
              "inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 font-mono text-xs transition-colors",
              active ? "border-primary bg-primary/10 text-link" : "border-border-strong text-muted hover:border-primary/40 hover:text-fg",
            )}
          >
            {f.label}
          </button>
        );
      })}
    </div>
  );
}
