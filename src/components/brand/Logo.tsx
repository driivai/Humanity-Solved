import Link from "next/link";
import { cn } from "@/components/ui/cn";

/** The logo mark: the same drawing as public/brand/logo-mark.svg, inlined so it needs no request. */
export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 112 112" aria-hidden="true" focusable="false" className={cn("shrink-0", className)}>
      <rect width="112" height="112" rx="28" fill="#2563EB" />
      <path d="M28 36 L50 56 L28 76" fill="none" stroke="#FFFFFF" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="58" y="70" width="28" height="10" rx="5" fill="#93C5FD" />
    </svg>
  );
}

const SIZES = {
  md: { mark: 28, link: "min-h-12 gap-2 text-lg" },
  sm: { mark: 20, link: "min-h-11 gap-1.5 text-sm" },
} as const;

/** Mark + "projectlucy" wordmark, linking home. `md` in the header, `sm` in the footer. */
export function Logo({ size = "md", className }: { size?: keyof typeof SIZES; className?: string }) {
  const s = SIZES[size];
  return (
    <Link href="/" aria-label="Project Lucy home" className={cn("inline-flex items-center font-sans leading-none tracking-tight", s.link, className)}>
      <LogoMark size={s.mark} />
      <span>
        <span className="font-normal text-muted">project</span>
        <span className="font-bold text-fg">lucy</span>
      </span>
    </Link>
  );
}
