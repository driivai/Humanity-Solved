// Inline SVG icons for UI primitives. Decorative by default (aria-hidden);
// the accompanying text label carries the meaning. No emoji icons.
type P = { className?: string };
const base = { fill: "none", stroke: "currentColor", "aria-hidden": true as const, focusable: "false" as const };

/** Queued: hollow clock-ish ring with a tick. */
export function QueuedIcon({ className = "h-3.5 w-3.5" }: P) {
  return (
    <svg viewBox="0 0 16 16" strokeWidth="1.6" className={className} {...base}>
      <circle cx="8" cy="8" r="5.5" strokeDasharray="2.4 2" />
    </svg>
  );
}

/** Working: three dots (the middle one pulses via CSS when animated). */
export function WorkingIcon({ className = "h-3.5 w-3.5" }: P) {
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden="true" focusable="false" fill="currentColor">
      <circle cx="3" cy="8" r="1.6" />
      <circle cx="8" cy="8" r="1.6" className="animate-pulse-soft" />
      <circle cx="13" cy="8" r="1.6" />
    </svg>
  );
}

/** Answered: a speech/terminal bracket. */
export function AnsweredIcon({ className = "h-3.5 w-3.5" }: P) {
  return (
    <svg viewBox="0 0 16 16" strokeWidth="1.6" className={className} {...base}>
      <path d="M3 3.5h10v7H7l-3 2.5v-2.5H3z" strokeLinejoin="round" />
    </svg>
  );
}

/** Confirmed: filled circle with a check (a human said it worked). */
export function ConfirmedIcon({ className = "h-3.5 w-3.5" }: P) {
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6.5" fill="currentColor" />
      <path d="M5 8.3l2 2 4-4.3" fill="none" stroke="var(--hs-bg)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Didn't work: circle with a cross. */
export function FailedIcon({ className = "h-3.5 w-3.5" }: P) {
  return (
    <svg viewBox="0 0 16 16" strokeWidth="1.6" className={className} {...base}>
      <circle cx="8" cy="8" r="6" />
      <path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" strokeLinecap="round" />
    </svg>
  );
}

export function SpinnerIcon({ className = "h-4 w-4" }: P) {
  return (
    <svg viewBox="0 0 16 16" strokeWidth="2" className={`animate-spin ${className}`} {...base}>
      <circle cx="8" cy="8" r="6" opacity="0.25" />
      <path d="M14 8a6 6 0 00-6-6" strokeLinecap="round" />
    </svg>
  );
}

export function CopyIcon({ className = "h-4 w-4" }: P) {
  return (
    <svg viewBox="0 0 16 16" strokeWidth="1.5" className={className} {...base}>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 3.5v-.5A1.5 1.5 0 009 1.5H4A1.5 1.5 0 002.5 3v5A1.5 1.5 0 004 9.5h.5" />
    </svg>
  );
}

export function CloseIcon({ className = "h-4 w-4" }: P) {
  return (
    <svg viewBox="0 0 16 16" strokeWidth="1.8" className={className} {...base}>
      <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
    </svg>
  );
}

export function ArrowRightIcon({ className = "h-4 w-4" }: P) {
  return (
    <svg viewBox="0 0 16 16" strokeWidth="1.8" className={className} {...base}>
      <path d="M3 8h10M9 4l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ReturnIcon({ className = "h-3.5 w-3.5" }: P) {
  return (
    <svg viewBox="0 0 16 16" strokeWidth="1.6" className={className} {...base}>
      <path d="M13 3.5v4.5a1.5 1.5 0 01-1.5 1.5H3.5M6.5 6.5l-3 3 3 3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function TrophyIcon({ className = "h-4 w-4" }: P) {
  return (
    <svg viewBox="0 0 16 16" strokeWidth="1.5" className={className} {...base}>
      <path d="M5 2.5h6v3.5a3 3 0 01-6 0zM5 3.5H2.5v1a2.5 2.5 0 002.6 2.5M11 3.5h2.5v1A2.5 2.5 0 0110.9 7M8 9v2.5M5.5 13.5h5M6.5 11.5h3v2h-3z" strokeLinejoin="round" />
    </svg>
  );
}
