import "server-only";
import { identityHash, randomToken } from "@/lib/crypto";
import { publicEnv, serverEnv } from "@/lib/env";
import { sendEmail } from "@/lib/services/email";
import { rateLimitHit } from "@/lib/services/questions";
import { adminClient } from "@/lib/supabase/admin";

// Double opt-in for emails (BB-07). An address only ever receives a confirmation email until its
// owner clicks through; no email contains attacker-controlled text (no question titles or bodies).

export type SubscriptionSource = "notify" | "asker";

const hashToken = (token: string) => identityHash(`notify-confirm:${token}`, serverEnv.identityHashSecret);
const CONFIRMATIONS_PER_ADDRESS_PER_DAY = 3;
const RESEND_AFTER_MS = 10 * 60_000;

export function confirmUrl(token: string): string {
  return `${publicEnv.siteUrl}/notify/confirm?t=${encodeURIComponent(token)}`;
}

/** The only email an unconfirmed address can receive. Fixed text, no board content. */
export function confirmationEmail(token: string, source: SubscriptionSource) {
  const why =
    source === "asker"
      ? "Someone asked a question on Project Lucy and gave this address for updates."
      : "Someone asked Project Lucy to email this address when a question is solved.";
  return {
    subject: "Confirm your email for Project Lucy",
    text: [
      why,
      "",
      "If that was you, confirm here:",
      confirmUrl(token),
      "",
      "If it wasn't you, ignore this email. Nothing else will be sent to this address.",
    ].join("\n"),
  };
}

/**
 * Records an unconfirmed subscription and sends one confirmation email (throttled per address and
 * per subscription). Already-confirmed subscriptions are left alone.
 */
export async function subscribe(questionId: string, email: string, source: SubscriptionSource): Promise<{ sent: boolean }> {
  const db = adminClient();
  const address = email.trim().toLowerCase();
  const { data: existing } = await db
    .from("question_subscribers")
    .select("confirmed_at, confirmation_sent_at")
    .eq("question_id", questionId)
    .eq("email", address)
    .maybeSingle();
  if (existing?.confirmed_at) return { sent: false };
  if (existing?.confirmation_sent_at && Date.now() - Date.parse(existing.confirmation_sent_at) < RESEND_AFTER_MS) {
    return { sent: false };
  }
  const token = randomToken(32);
  const row = { question_id: questionId, email: address, source, confirm_token_hash: hashToken(token) };
  const { error } = existing
    ? await db.from("question_subscribers").update({ confirm_token_hash: row.confirm_token_hash, source }).eq("question_id", questionId).eq("email", address)
    : await db.from("question_subscribers").insert(row);
  if (error) throw new Error(error.message);

  const perAddress = await rateLimitHit("confirm_email", identityHash(address, serverEnv.identityHashSecret), CONFIRMATIONS_PER_ADDRESS_PER_DAY, 86400);
  if (perAddress > 0) return { sent: false }; // stays unconfirmed; no mail-bombing an address
  const msg = confirmationEmail(token, source);
  const r = await sendEmail({ to: address, ...msg });
  await db.from("question_subscribers").update({ confirmation_sent_at: new Date().toISOString() }).eq("question_id", questionId).eq("email", address);
  return { sent: r.sent || r.logged };
}

export type ConfirmResult = { ok: true; questionId: string; source: SubscriptionSource } | { ok: false };

/** Confirms a subscription from its emailed token (single use). */
export async function confirmSubscription(token: string): Promise<ConfirmResult> {
  if (!token || token.length > 200) return { ok: false };
  const { data } = await adminClient()
    .from("question_subscribers")
    .update({ confirmed_at: new Date().toISOString(), confirm_token_hash: null })
    .eq("confirm_token_hash", hashToken(token))
    .is("confirmed_at", null)
    .select("question_id, source")
    .maybeSingle();
  if (!data) return { ok: false };
  return { ok: true, questionId: data.question_id as string, source: data.source as SubscriptionSource };
}
