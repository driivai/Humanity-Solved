import { afterAll, describe, expect, it } from "vitest";
import { admin, cleanup, makeQuestion, supabaseAvailable } from "./helpers";

const available = await supabaseAvailable();

describe.skipIf(!available)("anonymous asker manage links (integration, needs local Supabase)", async () => {
  afterAll(cleanup);
  const { createManageToken, redeemManageToken, manageUrl } = await import("@/lib/services/manageLinks");

  it("a manage token works once and registers the new device as an asker", async () => {
    const q = await makeQuestion();
    const token = await createManageToken(q, "page");
    expect(manageUrl(q, token)).toContain(`/q/${q}/manage?t=`);
    expect(await redeemManageToken(q, token, "device-2-hash")).toBe("ok");
    expect(await redeemManageToken(q, token, "device-3-hash")).toBe("used");
    const { data } = await admin().from("question_askers").select("token_hash").eq("question_id", q);
    expect(data!.map((d) => d.token_hash)).toEqual(["device-2-hash"]);
  });

  it("rejects tokens for another question, garbage tokens and expired tokens", async () => {
    const q1 = await makeQuestion();
    const q2 = await makeQuestion();
    const token = await createManageToken(q1, "email");
    expect(await redeemManageToken(q2, token, "x")).toBe("invalid");
    expect(await redeemManageToken(q1, "not-a-real-token", "x")).toBe("invalid");
    await admin().from("asker_manage_tokens").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("question_id", q1);
    expect(await redeemManageToken(q1, token, "x")).toBe("expired");
  });

  it("only stores a hash of the token", async () => {
    const q = await makeQuestion();
    const token = await createManageToken(q, "page");
    const { data } = await admin().from("asker_manage_tokens").select("token_hash").eq("question_id", q).single();
    expect(data!.token_hash).not.toContain(token);
    expect(data!.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
