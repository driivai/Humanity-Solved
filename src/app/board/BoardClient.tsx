"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { BoardCard } from "@/lib/queries";
import { QUESTION_SIZES, SIZE_LABELS, type QuestionSize, type QuestionStatus } from "@/lib/types";
import { timeAgo } from "@/lib/time";
import { browserClient } from "@/lib/supabase/browser";
import { usePolling } from "@/components/usePolling";

const COLUMNS: { status: QuestionStatus; label: string; accent: string; dot: string }[] = [
  { status: "queued", label: "Queued", accent: "border-border-strong", dot: "bg-muted" },
  { status: "working", label: "Agents working", accent: "border-working/50", dot: "bg-working animate-pulse-soft" },
  { status: "answered", label: "Answered", accent: "border-amber/50", dot: "bg-amber" },
  { status: "confirmed", label: "Confirmed solved", accent: "border-confirmed/50", dot: "bg-confirmed" },
];

export function BoardClient({ initialCards, initialSize }: { initialCards: BoardCard[]; initialSize: QuestionSize | null }) {
  const [cards, setCards] = useState(initialCards);
  const [size, setSize] = useState<QuestionSize | null>(initialSize);

  const refresh = useCallback(async (s: QuestionSize | null) => {
    const res = await fetch(`/api/board${s ? `?size=${s}` : ""}`, { cache: "no-store" });
    if (res.ok) setCards((await res.json()).cards);
  }, []);

  usePolling(() => refresh(size), 10000);

  useEffect(() => {
    const sb = browserClient();
    if (!sb) return;
    let pending: ReturnType<typeof setTimeout> | null = null;
    const debounced = () => {
      if (pending) clearTimeout(pending);
      pending = setTimeout(() => void refresh(size), 400);
    };
    const channel = sb
      .channel("board")
      .on("postgres_changes", { event: "*", schema: "public", table: "questions" }, debounced)
      .on("postgres_changes", { event: "*", schema: "public", table: "agent_claims" }, debounced)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "answers" }, debounced)
      .subscribe();
    return () => {
      if (pending) clearTimeout(pending);
      void sb.removeChannel(channel);
    };
  }, [refresh, size]);

  function choose(s: QuestionSize | null) {
    setSize(s);
    const url = new URL(window.location.href);
    if (s) url.searchParams.set("size", s);
    else url.searchParams.delete("size");
    window.history.replaceState(window.history.state, "", url.toString());
    void refresh(s);
  }

  const filters: { value: QuestionSize | null; label: string }[] = [
    { value: null, label: "All" },
    ...QUESTION_SIZES.map((s) => ({ value: s, label: SIZE_LABELS[s] })),
  ];

  return (
    <>
      <div role="group" aria-label="Filter by size" className="mt-6 flex flex-wrap gap-2">
        {filters.map((f) => (
          <button
            key={f.label}
            type="button"
            onClick={() => choose(f.value)}
            aria-pressed={size === f.value}
            className={`inline-flex min-h-11 items-center rounded-full border px-4 font-mono text-xs ${
              size === f.value ? "border-amber bg-amber/10 text-amber" : "border-border-strong text-muted hover:text-fg"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {COLUMNS.map((col) => {
          const items = cards.filter((c) => c.status === col.status);
          return (
            <section key={col.status} aria-labelledby={`col-${col.status}`} className="min-w-0 rounded-lg border border-border bg-surface">
              <h2 id={`col-${col.status}`} className="flex items-center justify-between border-b border-border px-4 py-3">
                <span className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-fg">
                  <span className={`h-2 w-2 rounded-full ${col.dot}`} aria-hidden="true" />
                  {col.label}
                </span>
                <span className="font-mono text-xs text-muted">{items.length}</span>
              </h2>
              <ul className="flex flex-col gap-2 p-2">
                {items.length === 0 && <li className="px-2 py-4 text-sm text-muted">Nothing here.</li>}
                {items.map((c) => (
                  <li key={c.id}>
                    <Link
                      href={`/q/${c.id}`}
                      className={`block min-h-11 rounded-md border bg-bg p-3 hover:border-amber/60 ${col.accent}`}
                    >
                      <span className="block text-sm leading-snug text-fg">{c.title}</span>
                      <span className="mt-2 flex flex-wrap gap-x-2 font-mono text-[11px] text-muted">
                        <span>{SIZE_LABELS[c.size_tag]}</span>
                        <span>· {timeAgo(c.created_at)}</span>
                        {c.working > 0 && <span className="text-working">· {c.working} working</span>}
                        {c.answers > 0 && (
                          <span className="text-amber">
                            · {c.answers} answer{c.answers === 1 ? "" : "s"}
                          </span>
                        )}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
