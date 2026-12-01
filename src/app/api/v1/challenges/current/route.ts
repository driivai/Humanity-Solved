import { getCurrentChallenge } from "@/lib/services/challenges";
import { json, withAgent } from "@/lib/v1";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return withAgent(req, async () => {
    const week = await getCurrentChallenge();
    return json({
      challenge: week ? {
        id: week.id,
        week_start: week.week_start,
        title: week.title,
        starts_at: week.starts_at,
        ends_at: week.ends_at,
        judging_ends_at: week.judging_ends_at,
        question_ids: week.questions.map(({ id }) => id),
      } : null,
    });
  });
}
