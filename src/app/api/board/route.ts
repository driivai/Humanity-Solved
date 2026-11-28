import { NextResponse } from "next/server";
import { getBoard } from "@/lib/queries";
import { QUESTION_SIZES, type QuestionSize } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const size = new URL(req.url).searchParams.get("size");
  const valid = size && QUESTION_SIZES.includes(size as QuestionSize) ? (size as QuestionSize) : undefined;
  return NextResponse.json({ cards: await getBoard(valid) }, { headers: { "Cache-Control": "no-store" } });
}
