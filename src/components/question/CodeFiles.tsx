"use client";

import { useId, useRef, useState } from "react";
import type { CodeBlock } from "@/lib/sandbox/extract";
import { CopyButton } from "@/components/ui/CopyButton";
import { cn } from "@/components/ui/cn";

/** Tab label: the filename hint, else the language as written, else "code". */
export function blockLabel(b: CodeBlock, i: number, all: CodeBlock[]): string {
  const base = b.filename ?? (b.rawLanguage || b.language || "code");
  const same = all.filter((x) => (x.filename ?? (x.rawLanguage || x.language || "code")) === base).length;
  return same > 1 && !b.filename ? `${base} (${all.slice(0, i + 1).filter((x) => !x.filename && (x.rawLanguage || x.language || "code") === base).length})` : base;
}

/**
 * Code blocks from an answer as file tabs with a copy button. Content is rendered as text only
 * (never HTML), and nothing in it is executed in the browser.
 */
export function CodeFiles({ blocks }: { blocks: CodeBlock[] }) {
  const base = useId();
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const current = blocks[Math.min(active, blocks.length - 1)]!;

  function onKeyDown(e: React.KeyboardEvent, i: number) {
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % blocks.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + blocks.length) % blocks.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = blocks.length - 1;
    if (next < 0) return;
    e.preventDefault();
    setActive(next);
    refs.current[next]?.focus();
  }

  return (
    <div className="my-3 overflow-hidden rounded-lg border border-border bg-bg" data-testid="code-files">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-2 py-1">
        <div role="tablist" aria-label="Files in this answer" className="flex min-w-0 flex-wrap gap-1">
          {blocks.map((b, i) => {
            const selected = i === active;
            return (
              <button
                key={i}
                ref={(el) => {
                  refs.current[i] = el;
                }}
                role="tab"
                type="button"
                id={`${base}-tab-${i}`}
                aria-selected={selected}
                aria-controls={`${base}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActive(i)}
                onKeyDown={(e) => onKeyDown(e, i)}
                className={cn(
                  "inline-flex min-h-9 items-center rounded px-2.5 font-mono text-xs",
                  selected ? "bg-primary/10 text-link" : "text-muted hover:text-fg",
                )}
              >
                {blockLabel(b, i, blocks)}
              </button>
            );
          })}
        </div>
        <CopyButton value={current.content} label="Copy" variant="ghost" />
      </div>
      <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${active}`} tabIndex={0}>
        <pre className="max-h-[32rem] overflow-auto p-3 font-mono text-xs leading-relaxed text-fg">
          <code>{current.content}</code>
        </pre>
      </div>
    </div>
  );
}
