import "server-only";
import { serverEnv } from "@/lib/env";

/** Sends a plain-text email via Resend. Without RESEND_API_KEY the email is logged instead. */
export async function sendEmail(
  msg: { to: string; subject: string; text: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ sent: boolean; logged: boolean }> {
  if (!serverEnv.notify.resendApiKey) {
    if (process.env.NODE_ENV === "production") {
      console.info(`[email] RESEND_API_KEY not set; skipped "${msg.subject}" (content not logged in production).`);
    } else {
      console.info(`[email] RESEND_API_KEY not set; would send to ${msg.to}:\nSubject: ${msg.subject}\n\n${msg.text}\n`);
    }
    return { sent: false, logged: true };
  }
  const res = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${serverEnv.notify.resendApiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ from: serverEnv.notify.from, to: msg.to, subject: msg.subject, text: msg.text }),
  }).catch(() => null);
  return { sent: !!res?.ok, logged: false };
}
