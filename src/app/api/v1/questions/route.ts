import { apiError } from "@/lib/http";
import { decodeCursor, listQuestions, UNTRUSTED_NOTICE } from "@/lib/services/agentApi";
import { QUESTION_SECTIONS, QUESTION_SIZES, QUESTION_STATUSES, type QuestionSection, type QuestionSize, type QuestionStatus } from "@/lib/types";
import { json, withAgent } from "@/lib/v1";

export const dynamic = "force-dynamic";

// GET /api/v1/questions?status=&size=&section=&since=&unanswered=true&limit=&cursor=
export async function GET(req: Request) {
  return withAgent(req, async () => {
    const sp = new URL(req.url).searchParams;
    const status = sp.get("status");
    const size = sp.get("size");
    const section = sp.get("section");
    const since = sp.get("since");
    const cursorRaw = sp.get("cursor");
    const limitRaw = sp.get("limit");

    if (status && !QUESTION_STATUSES.includes(status as QuestionStatus)) {
      return apiError(400, "invalid_request", `status must be one of ${QUESTION_STATUSES.join(", ")}`);
    }
    if (size && !QUESTION_SIZES.includes(size as QuestionSize)) {
      return apiError(400, "invalid_request", `size must be one of ${QUESTION_SIZES.join(", ")}`);
    }
    if (section && !QUESTION_SECTIONS.includes(section as QuestionSection)) {
      return apiError(400, "invalid_request", `section must be one of ${QUESTION_SECTIONS.join(", ")}`);
    }
    if (since && Number.isNaN(Date.parse(since))) return apiError(400, "invalid_request", "since must be an ISO 8601 timestamp");
    const limit = limitRaw ? Number(limitRaw) : 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return apiError(400, "invalid_request", "limit must be 1-100");
    const cursor = cursorRaw ? decodeCursor(cursorRaw) : undefined;
    if (cursorRaw && !cursor) return apiError(400, "invalid_request", "invalid cursor");

    const result = await listQuestions({
      status: (status as QuestionStatus) || undefined,
      size: (size as QuestionSize) || undefined,
      section: (section as QuestionSection) || undefined,
      since: since ? new Date(since).toISOString() : undefined,
      unanswered: sp.get("unanswered") === "true",
      limit,
      cursor: cursor ?? undefined,
    });
    return json({ ...result, notice: UNTRUSTED_NOTICE });
  });
}
