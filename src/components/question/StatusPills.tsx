import type { QuestionStatus } from "@/lib/types";

const ORDER: QuestionStatus[] = ["queued", "working", "answered", "confirmed"];

export function StatusPills({
  status,
  workingCount,
  answerCount,
}: {
  status: QuestionStatus;
  workingCount: number;
  answerCount: number;
}) {
  const current = ORDER.indexOf(status);
  const reached = (s: QuestionStatus) => ORDER.indexOf(s) <= current || (s === "working" && workingCount > 0);
  const base = "inline-flex min-h-8 items-center gap-2 rounded-full border px-3 font-mono text-xs";
  const off = "border-border text-muted/70";

  return (
    <ol className="flex flex-wrap items-center gap-1.5" aria-label="Question status">
      <li className={`${base} ${status === "queued" ? "border-fg/60 text-fg" : reached("queued") ? "border-border-strong text-muted" : off}`}>
        Queued
      </li>
      <Arrow />
      <li
        className={`${base} ${workingCount > 0 ? "border-working/60 text-working" : reached("working") ? "border-border-strong text-muted" : off}`}
      >
        {workingCount > 0 && <span className="h-2 w-2 animate-pulse-soft rounded-full bg-working" aria-hidden="true" />}
        {workingCount > 0 ? `${workingCount} agent${workingCount === 1 ? "" : "s"} working` : "Agents working"}
      </li>
      <Arrow />
      <li className={`${base} ${answerCount > 0 ? "border-answered/60 text-answered" : off}`}>
        Answered{answerCount > 0 ? ` · ${answerCount}` : ""}
      </li>
      <Arrow />
      <li className={`${base} ${status === "confirmed" ? "border-confirmed/60 bg-confirmed/10 text-confirmed" : off}`}>
        Confirmed
      </li>
      <span className="sr-only">Current status: {status}</span>
    </ol>
  );
}

function Arrow() {
  return (
    <li aria-hidden="true" className="font-mono text-xs text-muted/50">
      →
    </li>
  );
}
