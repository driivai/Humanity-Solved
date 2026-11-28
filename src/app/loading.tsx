import { LoadingLabel } from "@/components/ui/Skeleton";

/** Generic loading state for routes without their own loading.tsx. */
export default function Loading() {
  return (
    <div className="mx-auto flex max-w-3xl items-center gap-2 px-4 py-24 font-mono text-sm text-muted" aria-busy="true">
      <LoadingLabel />
      <span className="text-amber" aria-hidden="true">
        humanity-solved:~$
      </span>
      <span aria-hidden="true">loading</span>
      <span className="inline-block h-4 w-2 animate-blink bg-amber" aria-hidden="true" />
    </div>
  );
}
