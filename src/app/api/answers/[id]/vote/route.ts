import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { isUuid } from "@/lib/queries";
import { adminClient } from "@/lib/supabase/admin";
import { currentUser, serverClient } from "@/lib/supabase/server";

// Votes are written with the user's own session, so RLS enforces user_id = auth.uid().
async function voteCount(answerId: string) {
  const { count } = await adminClient().from("votes").select("user_id", { count: "exact", head: true }).eq("answer_id", answerId);
  return count ?? 0;
}

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return apiError(404, "not_found", "Answer not found");
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in to vote");
  const supabase = await serverClient();
  const { error } = await supabase.from("votes").insert({ answer_id: id, user_id: user.id });
  if (error && error.code !== "23505") {
    return apiError(error.code === "23503" ? 404 : 400, "vote_failed", "Could not record vote");
  }
  return NextResponse.json({ voted: true, votes: await voteCount(id) });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return apiError(404, "not_found", "Answer not found");
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in to vote");
  const supabase = await serverClient();
  await supabase.from("votes").delete().eq("answer_id", id).eq("user_id", user.id);
  return NextResponse.json({ voted: false, votes: await voteCount(id) });
}
