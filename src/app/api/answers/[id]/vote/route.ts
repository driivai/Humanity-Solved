import { NextResponse } from "next/server";
import { apiError, tooManyRequests } from "@/lib/http";
import { isUuid } from "@/lib/queries";
import { castVote, removeVote } from "@/lib/services/engagement";
import { currentUser } from "@/lib/supabase/server";

// Votes go through here (no direct client inserts). user_id always comes from the session.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return apiError(404, "not_found", "Answer not found");
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in to vote");
  const r = await castVote(user.id, id);
  if (!r.ok) return r.status === 429 ? tooManyRequests(r.retryAfter ?? 3600, r.message) : apiError(r.status, r.code, r.message);
  return NextResponse.json({ voted: true, votes: r.votes });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return apiError(404, "not_found", "Answer not found");
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in to vote");
  const r = await removeVote(user.id, id);
  if (!r.ok) return r.status === 429 ? tooManyRequests(r.retryAfter ?? 3600, r.message) : apiError(r.status, r.code, r.message);
  return NextResponse.json({ voted: false, votes: r.votes });
}
