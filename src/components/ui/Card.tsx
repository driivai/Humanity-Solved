import { cn } from "./cn";

type CardProps = React.HTMLAttributes<HTMLElement> & {
  as?: "div" | "section" | "article" | "li" | "aside";
  /** "raised" adds the stronger border used for primary content. */
  tone?: "default" | "raised" | "inset" | "accent";
  padded?: boolean;
};

const TONES = {
  default: "border-border bg-surface",
  raised: "border-border-strong bg-surface",
  inset: "border-border bg-bg",
  accent: "border-primary/60 bg-primary/[0.05]",
};

export function Card({ as: Tag = "div", tone = "default", padded = true, className, ...rest }: CardProps) {
  return <Tag className={cn("rounded-lg border", TONES[tone], padded && "p-4 sm:p-5", className)} {...rest} />;
}

/** Small mono uppercase label used for section headings inside cards. */
export function Eyebrow({ className, ...rest }: React.HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn("font-mono text-xs uppercase tracking-wider text-muted", className)} {...rest} />;
}
