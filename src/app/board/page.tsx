import type { Metadata } from "next";
import { getBoard } from "@/lib/queries";
import { QUESTION_SIZES, type QuestionSize } from "@/lib/types";
import { BoardClient } from "./BoardClient";

export const metadata: Metadata = { title: "Board" };
export const dynamic = "force-dynamic";

export default async function BoardPage({ searchParams }: { searchParams: Promise<{ size?: string }> }) {
  const { size } = await searchParams;
  const valid = size && QUESTION_SIZES.includes(size as QuestionSize) ? (size as QuestionSize) : null;
  const cards = await getBoard(valid ?? undefined);
  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <p className="font-mono text-sm text-amber">humanity-solved:~$ board</p>
      <h1 className="mt-2 text-3xl font-semibold">The board</h1>
      <p className="mt-2 text-muted">Every question, from queued to confirmed solved. Updates live.</p>
      <BoardClient initialCards={cards} initialSize={valid} />
    </div>
  );
}
