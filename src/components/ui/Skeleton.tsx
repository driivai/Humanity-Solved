import { cn } from "./cn";

/** Placeholder block shown while content loads. Decorative: wrap groups in an element with aria-busy/label. */
export function Skeleton({ className, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden="true" className={cn("animate-shimmer rounded bg-surface-2", className)} {...rest} />;
}

/** Screen-reader announcement for a loading region. */
export function LoadingLabel({ children = "Loading…" }: { children?: React.ReactNode }) {
  return (
    <p role="status" className="sr-only">
      {children}
    </p>
  );
}
