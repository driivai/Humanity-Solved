import { afterAll, describe, expect, it, vi } from "vitest";
import { admin, cleanup, makeQuestion, rid, supabaseAvailable } from "./helpers";

const available = await supabaseAvailable();

describe.skipIf(!available)("notify-me double opt-in (BB-07)", async () => {
  afterAll(cleanup);
  const { subscribe, confirmSubscription, confirmationEmail } = await import("@/lib/services/subscriptions");
  const { notifySubscribers, solvedEmail } = await import("@/lib/services/notify");

  /** Captures what sendEmail would log (no RESEND_API_KEY in tests) and returns the confirm token. */
  async function subscribeAndCaptureToken(q: string, email: string, source: "notify" | "asker" = "notify") {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    await subscribe(q, email, source);
    const logged = info.mock.calls.map((c) => String(c[0])).join("\n");
    info.mockRestore();
    return { logged, token: /\/notify\/confirm\?t=([A-Za-z0-9_%-]+)/.exec(logged)?.[1] };
  }

  it("emails contain fixed text only, never board content", () => {
    const c = confirmationEmail("tok", "notify");
    const s = solvedEmail("00000000-0000-4000-8000-000000000001");
    for (const m of [c, s, confirmationEmail("tok", "asker")]) {
      expect(m.subject).toMatch(/^(Confirm your email for Project Lucy|A question you follow on Project Lucy was solved)$/);
    }
    expect(s.text).not.toMatch(/"/); // no quoted title
  });

  it("an unconfirmed address only receives the confirmation email, which carries no question text", async () => {
    const q = await makeQuestion(`URGENT reset your password at evil.example ${rid()}?`);
    const email = `opt-${rid()}@example.org`;
    const { logged, token } = await subscribeAndCaptureToken(q, email);
    expect(token).toBeTruthy();
    expect(logged).toContain("Confirm your email for Project Lucy");
    expect(logged).not.toContain("evil.example");
    const { data } = await admin().from("question_subscribers").select("confirmed_at, confirm_token_hash").eq("question_id", q).eq("email", email).single();
    expect(data!.confirmed_at).toBeNull();
    expect(data!.confirm_token_hash).not.toContain(token!);
  });

  it("only confirmed subscribers get the 'solved' email; tokens are single use", async () => {
    const q = await makeQuestion();
    const confirmed = `yes-${rid()}@example.org`;
    const unconfirmed = `no-${rid()}@example.org`;
    const { token } = await subscribeAndCaptureToken(q, confirmed);
    await subscribeAndCaptureToken(q, unconfirmed);
    expect(await confirmSubscription(decodeURIComponent(token!))).toEqual({ ok: true, questionId: q, source: "notify" });
    expect(await confirmSubscription(decodeURIComponent(token!))).toEqual({ ok: false });
    expect(await confirmSubscription("garbage")).toEqual({ ok: false });

    await admin().from("questions").update({ status: "confirmed" }).eq("id", q);
    const sent: string[] = [];
    const fetchImpl = vi.fn(async (_u: string | URL, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)).to);
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const before = process.env.RESEND_API_KEY;
    process.env.RESEND_API_KEY = "re_test_only";
    try {
      expect(await notifySubscribers(q, fetchImpl)).toBe(1);
    } finally {
      if (before === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = before;
    }
    expect(sent).toEqual([confirmed]);
  });

  it("throttles confirmation emails per address (no mail-bombing a victim)", async () => {
    const email = `bomb-${rid()}@example.org`;
    let sends = 0;
    for (let i = 0; i < 5; i++) {
      const { token } = await subscribeAndCaptureToken(await makeQuestion(), email);
      if (token) sends++;
    }
    expect(sends).toBe(3);
  });

  it("confirming the asker's own email continues to the manage-link page", async () => {
    const q = await makeQuestion();
    const { token } = await subscribeAndCaptureToken(q, `asker-${rid()}@example.org`, "asker");
    const { POST } = await import("@/app/api/notify/confirm/route");
    const form = new URLSearchParams({ t: decodeURIComponent(token!) });
    const res = await POST(
      new Request("http://localhost:3000/api/notify/confirm", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:3000" },
        body: form.toString(),
      }),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toMatch(new RegExp(`/q/${q}/manage\\?t=`));
    const cross = await POST(
      new Request("http://localhost:3000/api/notify/confirm", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" },
        body: form.toString(),
      }),
    );
    expect(cross.headers.get("location")).toContain("error=1");
  });
});
