import "server-only";
import { cookies } from "next/headers";
import { identityHash, randomToken } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { questionAskerUserId } from "@/lib/queries";
import { adminClient } from "@/lib/supabase/admin";
import { currentUser } from "@/lib/supabase/server";

// Anonymous askers get a random browser token (httpOnly cookie). The DB stores
// only an HMAC of it, so the asker can confirm outcomes and add follow-ups
// without an account, from the same browser.
export const ASKER_COOKIE = "lucy_asker";

export async function readAskerTokenHash(): Promise<string | null> {
  const token = (await cookies()).get(ASKER_COOKIE)?.value;
  if (!token || token.length < 20) return null;
  return identityHash(token, serverEnv.identityHashSecret);
}

const ASKER_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "lax" as const, // not sent on cross-site POSTs
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 60 * 60 * 24 * 365 * 2,
};

/**
 * The hash of this browser's asker token, issuing a new token if there is none. The cookie for a
 * NEW token is only written when `commit()` is called, so a failed action (e.g. a junk manage
 * token) never replaces a visitor's cookie (BB-06).
 */
export async function prepareAskerToken(): Promise<{ hash: string; isNew: boolean; commit: () => Promise<void> }> {
  const store = await cookies();
  const existing = store.get(ASKER_COOKIE)?.value;
  if (existing && existing.length >= 20) {
    return { hash: identityHash(existing, serverEnv.identityHashSecret), isNew: false, commit: async () => {} };
  }
  const token = randomToken(32);
  return {
    hash: identityHash(token, serverEnv.identityHashSecret),
    isNew: true,
    commit: async () => {
      (await cookies()).set(ASKER_COOKIE, token, ASKER_COOKIE_OPTIONS);
    },
  };
}

/** Returns the hash of the existing or newly issued asker token (sets the cookie). */
export async function ensureAskerTokenHash(): Promise<string> {
  const t = await prepareAskerToken();
  await t.commit();
  return t.hash;
}

export interface AskerCheck {
  isAsker: boolean;
  viaAccount: boolean;
  userId: string | null;
}

/** Is the current visitor the asker of this question (by account or by browser token)? */
export async function checkAsker(question: { id: string }): Promise<AskerCheck> {
  const user = await currentUser();
  if (user && (await questionAskerUserId(question.id)) === user.id) {
    return { isAsker: true, viaAccount: true, userId: user.id };
  }
  const tokenHash = await readAskerTokenHash();
  if (tokenHash) {
    // Any device the asker registered (original browser, or one claimed with a manage link).
    const { data } = await adminClient()
      .from("question_askers")
      .select("question_id")
      .eq("question_id", question.id)
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (data) return { isAsker: true, viaAccount: false, userId: user?.id ?? null };
  }
  return { isAsker: false, viaAccount: false, userId: user?.id ?? null };
}

/** Asker, or a signed-in user the asker approved as a delegate. */
export async function canConfirm(question: { id: string }): Promise<boolean> {
  const asker = await checkAsker(question);
  if (asker.isAsker) return true;
  if (!asker.userId) return false;
  const { data } = await adminClient()
    .from("question_delegates")
    .select("user_id")
    .eq("question_id", question.id)
    .eq("user_id", asker.userId)
    .maybeSingle();
  return !!data;
}
