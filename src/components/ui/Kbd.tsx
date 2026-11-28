import { cn } from "./cn";

/** Keyboard key hint, e.g. <Kbd>Enter</Kbd>. */
export function Kbd({ className, ...rest }: React.HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      className={cn(
        "inline-flex min-w-[1.5rem] items-center justify-center rounded border border-border-strong border-b-2 bg-surface-2 px-1.5 py-px font-mono text-[11px] leading-4 text-muted",
        className,
      )}
      {...rest}
    />
  );
}
