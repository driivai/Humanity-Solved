import { cn } from "./cn";
import { CopyButton } from "./CopyButton";

/** Terminal-style command block with a copy button. `copyValue` defaults to the code minus # comments. */
export function Code({ code, copyValue, label = "Copy", className }: { code: string; copyValue?: string; label?: string; className?: string }) {
  const value =
    copyValue ??
    code
      .split("\n")
      .map((l) => l.replace(/\s+#.*$/, ""))
      .filter((l) => l.trim() && !l.trim().startsWith("#"))
      .join("\n");
  return (
    <div className={cn("relative rounded-lg border border-border bg-bg", className)}>
      <pre tabIndex={0} className="overflow-x-auto p-4 pr-24 font-mono text-xs leading-relaxed text-fg">
        <code>{code}</code>
      </pre>
      <div className="absolute right-1.5 top-1.5">
        <CopyButton value={value} label={label} />
      </div>
    </div>
  );
}
