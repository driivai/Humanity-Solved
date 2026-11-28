import type { Metadata } from "next";
import { getBoard } from "@/lib/queries";
import { BoardClient } from "./BoardClient";
import { parseSize } from "./filters";
import { BoardHeader } from "./BoardHeader";

export const metadata: Metadata = { title: "Board" };
export const dynamic = "force-dynamic";

export default async function BoardPage({ searchParams }: { searchParams: Promise<{ size?: string }> }) {
  const { size } = await searchParams;
  const valid = parseSize(size);
  const cards = await getBoard(valid ?? undefined);
  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <BoardHeader />
      <BoardClient initialCards={cards} initialSize={valid} />
    </div>
  );
}
