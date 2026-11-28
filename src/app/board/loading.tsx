import { Skeleton, LoadingLabel } from "@/components/ui/Skeleton";
import { BoardHeader } from "./BoardHeader";

export default function BoardLoading() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-8" aria-busy="true">
      <LoadingLabel>Loading the board…</LoadingLabel>
      <BoardHeader />
      <div className="mt-6 flex gap-2" aria-hidden="true">
        {[48, 80, 80, 92].map((w, i) => (
          <Skeleton key={i} className="h-11 rounded-full" style={{ width: w }} />
        ))}
      </div>
      <Skeleton className="mt-4 h-14 rounded-lg md:hidden" />
      <div className="mt-4 grid grid-cols-1 gap-4 md:mt-6 md:grid-cols-2 lg:grid-cols-4" aria-hidden="true">
        {[3, 2, 4, 2].map((n, col) => (
          <div key={col} className={`rounded-lg border border-border bg-surface ${col > 0 ? "hidden md:block" : ""}`}>
            <div className="flex min-h-12 items-center justify-between border-b border-border px-4">
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-4 w-6 rounded-full" />
            </div>
            <div className="flex flex-col gap-2 p-2">
              {Array.from({ length: n }).map((_, i) => (
                <div key={i} className="rounded-md border border-border bg-bg p-3">
                  <Skeleton className="h-3.5 w-11/12" />
                  <Skeleton className="mt-2 h-3.5 w-2/3" />
                  <Skeleton className="mt-3 h-2.5 w-1/3" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
