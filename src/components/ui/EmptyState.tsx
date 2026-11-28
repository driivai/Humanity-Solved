import { cn } from "./cn";

/** Friendly "nothing here yet" block with an optional action. */
export function EmptyState({
  title,
  children,
  action,
  icon,
  compact = false,
  className,
}: {
  title: React.ReactNode;
  children?: React.ReactNode;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center rounded-lg border border-dashed border-border-strong text-center",
        compact ? "gap-1.5 px-3 py-6" : "gap-2 px-6 py-10",
        className,
      )}
    >
      {icon && <div className="mb-1 text-subtle">{icon}</div>}
      <p className={cn("font-mono text-fg", compact ? "text-xs" : "text-sm")}>{title}</p>
      {children && <div className={cn("max-w-sm text-muted", compact ? "text-xs" : "text-sm")}>{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
