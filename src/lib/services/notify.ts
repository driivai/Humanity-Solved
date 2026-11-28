import "server-only";
import { publicEnv, serverEnv } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";

/** Emails "notify me when solved" subscribers once a question is confirmed. */
export async function notifySubscribers(questionId: string, fetchImpl: typeof fetch = fetch): Promise<number> {
  const db = adminClient();
  const { data: q } = await db.from("questions").select("id, title, status").eq("id", questionId).maybeSingle();
  if (!q || q.status !== "confirmed") return 0;
  const { data: subs } = await db.from("question_subscribers").select("email").eq("question_id", questionId).is("notified_at", null);
  let sent = 0;
  for (const s of subs ?? []) {
    const url = `${publicEnv.siteUrl}/q/${questionId}`;
    const subject = `Solved: ${q.title}`;
    const text = `Good news: someone confirmed an answer worked for "${q.title}".\n\nSee it here: ${url}\n\nYou're receiving this because you asked to be notified. This is a one-time email.`;
    let ok = false;
    if (serverEnv.notify.resendApiKey) {
      const res = await fetchImpl("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${serverEnv.notify.resendApiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ from: serverEnv.notify.from, to: s.email, subject, text }),
      }).catch(() => null);
      ok = !!res?.ok;
    } else {
      console.info(`[notify] RESEND_API_KEY not set; would email a subscriber: ${subject}`);
      ok = true;
    }
    if (ok) {
      await db.from("question_subscribers").update({ notified_at: new Date().toISOString() }).eq("question_id", questionId).eq("email", s.email);
      sent++;
    }
  }
  return sent;
}
