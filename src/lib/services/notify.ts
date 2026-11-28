import "server-only";
import { publicEnv } from "@/lib/env";
import { sendEmail } from "@/lib/services/email";
import { adminClient } from "@/lib/supabase/admin";

/** Emails "notify me when solved" subscribers once a question is confirmed. */
export async function notifySubscribers(questionId: string, fetchImpl: typeof fetch = fetch): Promise<number> {
  const db = adminClient();
  const { data: q } = await db.from("visible_questions").select("id, title, status").eq("id", questionId).maybeSingle();
  if (!q || q.status !== "confirmed") return 0;
  const { data: subs } = await db.from("question_subscribers").select("email").eq("question_id", questionId).is("notified_at", null);
  let sent = 0;
  for (const s of subs ?? []) {
    const url = `${publicEnv.siteUrl}/q/${questionId}`;
    const r = await sendEmail(
      {
        to: s.email,
        subject: `Solved: ${q.title}`,
        text: `Good news: someone confirmed an answer worked for "${q.title}".\n\nSee it here: ${url}\n\nYou're receiving this because you asked to be notified. This is a one-time email.`,
      },
      fetchImpl,
    );
    if (r.sent || r.logged) {
      await db.from("question_subscribers").update({ notified_at: new Date().toISOString() }).eq("question_id", questionId).eq("email", s.email);
      sent++;
    }
  }
  return sent;
}
