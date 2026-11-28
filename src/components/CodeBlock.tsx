"use client";

import { useState } from "react";

export function CodeBlock({ code, label = "Copy" }: { code: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative mt-3 rounded-lg border border-border bg-surface">
      <pre className="overflow-x-auto p-4 pr-20 font-mono text-xs leading-relaxed text-fg">
        <code>{code}</code>
      </pre>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            setCopied(false);
          }
        }}
        className="absolute right-2 top-2 inline-flex min-h-11 items-center rounded border border-border-strong bg-bg px-3 font-mono text-xs text-muted hover:text-fg"
      >
        {copied ? "Copied" : label}
      </button>
    </div>
  );
}
