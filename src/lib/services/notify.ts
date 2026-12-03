import "server-only";
import { publicEnv } from "@/lib/env";
import { usersWithAnswersMuted } from "@/lib/services/account";
import { sendEmail } from "@/lib/services/email";
import { adminClient } from "@/lib/supabase/admin";

/** The "solved" email. Fixed text and a link only: no question title or other board text (BB-07). */
export function solvedEmail(questionId: string) {
  return {
    subject: "A question you follow on Project Lucy was solved",
    text: [
      "Someone confirmed that an answer worked for a question you asked to follow on Project Lucy.",
      "",
      `See it here: ${publicEnv.siteUrl}/q/${questionId}`,
      "",
      "This is a one-time email.",
    ].join("\n"),
  };
}

/** Emails CONFIRMED (double opt-in) subscribers once a question is confirmed solved. */
export async function notifySubscribers(questionId: string, fetchImpl: typeof fetch = fetch): Promise<number> {
  const db = adminClient();
  const { data: q } = await db.from("visible_questions").select("id, status").eq("id", questionId).maybeSingle();
  if (!q || q.status !== "confirmed") return 0;
  const { data: subs } = await db
    .from("question_subscribers")
    .select("email, user_id")
    .eq("question_id", questionId)
    .is("notified_at", null)
    .not("confirmed_at", "is", null);
  // Subscriptions that moved to an account follow its "email me about answers" setting.
  const muted = await usersWithAnswersMuted((subs ?? []).map((s) => s.user_id as string));
  let sent = 0;
  for (const s of subs ?? []) {
    if (s.user_id && muted.has(s.user_id as string)) continue;
    const r = await sendEmail({ to: s.email, ...solvedEmail(questionId) }, fetchImpl);
    if (r.sent || r.logged) {
      await db.from("question_subscribers").update({ notified_at: new Date().toISOString() }).eq("question_id", questionId).eq("email", s.email);
      sent++;
    }
  }
  return sent;
}
