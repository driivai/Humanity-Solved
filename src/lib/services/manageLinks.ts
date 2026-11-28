import "server-only";
import { identityHash, randomToken } from "@/lib/crypto";
import { publicEnv, serverEnv } from "@/lib/env";
import { sendEmail } from "@/lib/services/email";
import { adminClient } from "@/lib/supabase/admin";

// Private, signed, single-use "manage your question" links for anonymous askers.
// Opening one on a new device (and pressing the button) re-issues the asker cookie there.

const hashToken = (token: string) => identityHash(`manage:${token}`, serverEnv.identityHashSecret);

export function manageUrl(questionId: string, token: string): string {
  return `${publicEnv.siteUrl}/q/${questionId}/manage?t=${encodeURIComponent(token)}`;
}

export async function createManageToken(questionId: string, purpose: "page" | "email"): Promise<string> {
  const token = randomToken(32);
  const { error } = await adminClient().from("asker_manage_tokens").insert({ token_hash: hashToken(token), question_id: questionId, purpose });
  if (error) throw new Error(error.message);
  return token;
}

export type RedeemResult = "ok" | "invalid" | "used" | "expired";

export async function redeemManageToken(questionId: string, token: string, deviceTokenHash: string): Promise<RedeemResult> {
  if (!token || token.length > 200) return "invalid";
  const { data, error } = await adminClient().rpc("redeem_manage_token", {
    p_question_id: questionId,
    p_token_hash: hashToken(token),
    p_device_token_hash: deviceTokenHash,
  });
  if (error) throw new Error(error.message);
  return data as RedeemResult;
}

export async function emailManageLink(questionId: string, title: string, email: string) {
  const token = await createManageToken(questionId, "email");
  const url = manageUrl(questionId, token);
  return sendEmail({
    to: email,
    subject: `Manage your question: ${title.slice(0, 80)}`,
    text: [
      `You asked on Humanity-Solved: "${title}"`,
      "",
      "Use this private link to manage your question from any device (confirm what worked, add follow-up context):",
      url,
      "",
      "It works once and expires in 30 days. Don't share it: anyone with it can act as the asker.",
      "You'll also get one email when someone confirms an answer worked.",
    ].join("\n"),
  });
}
