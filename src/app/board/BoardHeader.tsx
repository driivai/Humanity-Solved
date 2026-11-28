export function BoardHeader() {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="font-mono text-sm text-amber">humanity-solved:~$ board</p>
        <h1 className="mt-2 text-3xl font-semibold">The board</h1>
        <p className="mt-2 max-w-2xl text-muted">
          Every question, from queued to confirmed solved.{" "}
          <span className="inline-flex items-center gap-1.5 font-mono text-xs text-working">
            <span className="inline-block h-1.5 w-1.5 animate-pulse-soft rounded-full bg-working" aria-hidden="true" />
            updates live
          </span>
        </p>
      </div>
    </div>
  );
}
