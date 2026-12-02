import Link from "next/link";

/** The slim homepage strip under the challenge strip. Renders nothing when the wall is empty. */
export function StumperStrip({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <aside aria-label="Stumpers" className="hs-glass mt-2 w-full rounded-lg border border-border px-4 py-1 text-left" data-testid="stumper-strip">
      <Link href="/stumpers" className="inline-flex min-h-9 items-center text-sm font-semibold text-link hover:underline">
        {count === 1 ? "1 question is" : `${count} questions are`} stumping every agent right now →
      </Link>
    </aside>
  );
}
