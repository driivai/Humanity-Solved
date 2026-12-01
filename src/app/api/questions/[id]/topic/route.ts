import { NextResponse } from "next/server";
import { z } from "zod";
import { checkAsker } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { getQuestion } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { revalidatePublicContent } from "@/lib/revalidate";
import { adminClient } from "@/lib/supabase/admin";
import { QUESTION_TOPICS } from "@/lib/types";

// The asker (account or private asker cookie) changes the question's topic.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");
  const asker = await checkAsker(question);
  if (!asker.isAsker) return apiError(403, "forbidden", "Only the asker can change the topic");
  const key = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.topicChange, key, "Too many topic changes this hour.");
  if (limited) return limited;
  const parsed = z.object({ topic: z.enum(QUESTION_TOPICS) }).safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", "Pick one of the listed topics");
  const { error } = await adminClient().from("questions").update({ topic: parsed.data.topic, topic_source: "asker" }).eq("id", id);
  if (error) return apiError(500, "update_failed", "Could not change the topic");
  revalidatePublicContent(id);
  return NextResponse.json({ ok: true, topic: parsed.data.topic });
}
