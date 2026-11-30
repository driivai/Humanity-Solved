import { forwardRef } from "react";
import { cn } from "./cn";
import { SpinnerIcon } from "./icons";

export type ButtonVariant = "primary" | "secondary" | "accent" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-primary-strong text-white font-semibold hover:bg-primary-deep active:bg-primary-deep",
  secondary: "border border-border-strong bg-surface text-fg hover:border-primary/60 hover:bg-surface-2",
  accent: "border border-primary/60 text-link hover:bg-primary/10",
  ghost: "text-muted hover:bg-surface-2 hover:text-fg",
  danger: "border border-danger/50 text-danger hover:bg-danger/10",
};

// Every size keeps a 44px minimum touch target; "sm" only tightens padding and type.
const SIZES: Record<ButtonSize, string> = {
  sm: "min-h-11 px-3 text-xs gap-1.5",
  md: "min-h-11 px-4 text-sm gap-2",
  lg: "min-h-12 px-5 text-sm sm:text-base gap-2",
};

/** Class string for anything that should look like a button (e.g. a Next <Link>). */
export function buttonClasses({
  variant = "primary",
  size = "md",
  className,
}: { variant?: ButtonVariant; size?: ButtonSize; className?: string } = {}): string {
  return cn(
    "inline-flex items-center justify-center rounded-md font-mono whitespace-nowrap select-none",
    "transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
    "disabled:cursor-not-allowed disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
    VARIANTS[variant],
    SIZES[size],
    className,
  );
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner, sets aria-busy and blocks clicks. */
  loading?: boolean;
  /** Text shown while loading (defaults to the children). */
  loadingText?: React.ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "primary", size = "md", loading = false, loadingText, disabled, className, children, type = "button", onClick, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      // A loading button stays focusable (aria-disabled) so focus is not lost mid-action.
      disabled={disabled}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      onClick={(e) => {
        if (loading) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      className={buttonClasses({ variant, size, className })}
      {...rest}
    >
      {loading && <SpinnerIcon className="h-4 w-4 shrink-0" />}
      {loading && loadingText !== undefined ? loadingText : children}
    </button>
  );
});
