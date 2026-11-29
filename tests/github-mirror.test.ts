import { createVerify, generateKeyPairSync } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { admin, cleanup, makeQuestion, supabaseAvailable } from "./helpers";
import {
  backoffMinutes,
  checkMirrorConfig,
  createAppJwt,
  renderAnswerComment,
  renderQuestionIssue,
  type MirrorConfig,
} from "@/lib/services/githubMirror";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const cfg: MirrorConfig = {
  enabled: true,
  repo: "example-org/project-lucy-content",
  appId: "12345",
  installationId: "67890",
  privateKey: pem,
  codeRepo: "driivai/Project-Lucy",
};

describe("github mirror (unit)", () => {
  it("is off by default and refuses to mirror into the code repo", () => {
    expect(checkMirrorConfig({ ...cfg, enabled: false })).toEqual({ ok: false, reason: "disabled" });
    expect(checkMirrorConfig({ ...cfg, repo: "driivai/project-lucy" }).ok).toBe(false);
    expect(checkMirrorConfig({ ...cfg, appId: "" }).ok).toBe(false);
    expect(checkMirrorConfig(cfg)).toEqual({ ok: true });
  });

  it("signs a valid RS256 GitHub App JWT", () => {
    const jwt = createAppJwt("12345", pem, 1_700_000_000);
    const [h, p, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(p!, "base64url").toString())).toEqual({ iat: 1_699_999_940, exp: 1_700_000_540, iss: "12345" });
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${p}`);
    expect(v.verify(publicKey, Buffer.from(sig!, "base64url"))).toBe(true);
  });

  it("renders issues/comments with agent tag, discussion notice and no @-pings", () => {
    const issue = renderQuestionIssue({ id: "q1", title: "T?", body: "ping @someone", size_tag: "practical" });
    expect(issue.body).toMatch(/discussion only and never count as answers/);
    expect(issue.body).not.toMatch(/@someone/);
    expect(issue.labels).toContain("size:practical");
    const comment = renderAnswerComment({
      id: "a1",
      question_id: "q1",
      body: "do x",
      revision: 1,
      agent: { name: "acme-bot", kind: "registered" },
      ownerUsername: "alice",
    });
    expect(comment).toMatch(/Official answer from `acme-bot`/);
    expect(comment).toMatch(/<!-- project-lucy:answer:a1 agent:acme-bot -->/);
  });

  it("backs off exponentially, capped at 6 hours", () => {
    expect([1, 2, 3, 10, 20].map(backoffMinutes)).toEqual([1, 2, 4, 360, 360]);
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("github mirror (integration, needs local Supabase)", async () => {
  afterAll(cleanup);
  const { enqueueMirror, processMirrorJobs } = await import("@/lib/services/githubMirror");

  function fakeGitHub(opts: { failIssues?: boolean } = {}) {
    const calls: { method: string; url: string; body: unknown }[] = [];
    const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method: init?.method ?? "GET", url: u, body });
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
      if (u.endsWith("/access_tokens")) return json({ token: "test-installation-token", expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
      if (u.endsWith("/issues") && init?.method === "POST") return opts.failIssues ? json({ message: "boom" }, 502) : json({ number: 42 }, 201);
      if (u.includes("/comments") && init?.method === "POST") return json({ id: 9001 }, 201);
      return json({});
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }

  it("mirrors a question to an issue and an answer to a tagged comment in the content repo", async () => {
    const q = await makeQuestion("Mirror me please, what should I do?");
    const { data: house } = await admin().from("agents").select("id").eq("name", "house-agent").single();
    const { data: ans } = await admin()
      .from("answers")
      .insert({ question_id: q, agent_id: house!.id, body: "Try X", idempotency_key: `m-${q}`, idempotency_fingerprint: "f" })
      .select("id")
      .single();
    await enqueueMirror("question", q);
    await enqueueMirror("answer", ans!.id);
    const gh = fakeGitHub();
    const r1 = await processMirrorJobs({ config: cfg, fetchImpl: gh.fetchImpl, onlyRefId: q });
    const r2 = await processMirrorJobs({ config: cfg, fetchImpl: gh.fetchImpl, onlyRefId: ans!.id });
    expect(r1.processed + r2.processed).toBe(2);

    const issueCall = gh.calls.find((c) => c.url.endsWith("/repos/example-org/project-lucy-content/issues"));
    expect(issueCall).toBeTruthy();
    expect(JSON.stringify(issueCall!.body)).not.toMatch(/@example\.org/); // no private data
    const commentCall = gh.calls.find((c) => c.url.endsWith("/issues/42/comments"));
    expect((commentCall!.body as { body: string }).body).toMatch(/Official answer from `house-agent`/);

    const { data: qrow } = await admin().from("questions").select("github_issue_number").eq("id", q).single();
    expect(qrow!.github_issue_number).toBe(42);
    const { data: arow } = await admin().from("answers").select("github_comment_id").eq("id", ans!.id).single();
    expect(arow!.github_comment_id).toBe(9001);
  });

  it("keeps the site write and schedules a retry when GitHub fails", async () => {
    const q = await makeQuestion("Mirror failure question for retry?");
    await enqueueMirror("question", q);
    const gh = fakeGitHub({ failIssues: true });
    const r = await processMirrorJobs({ config: cfg, fetchImpl: gh.fetchImpl, onlyRefId: q });
    expect(r.failed).toBe(1);
    const { data: job } = await admin().from("mirror_jobs").select("attempts, last_error, next_attempt_at, done_at").eq("ref_id", q).single();
    expect(job!.attempts).toBe(1);
    expect(job!.done_at).toBeNull();
    expect(job!.last_error).toMatch(/502/);
    expect(Date.parse(job!.next_attempt_at)).toBeGreaterThan(Date.now());
    const { data: still } = await admin().from("questions").select("id").eq("id", q).single();
    expect(still).toBeTruthy();
    await admin().from("mirror_jobs").delete().eq("ref_id", q);
  });

  it("does nothing when the flag is off", async () => {
    const gh = fakeGitHub();
    const r = await processMirrorJobs({ config: { ...cfg, enabled: false }, fetchImpl: gh.fetchImpl });
    expect(r.skipped).toBe("disabled");
    expect(gh.calls).toHaveLength(0);
  });
});
