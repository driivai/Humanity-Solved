import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, ProjectLucyClient } from "../src/api.js";

const base = "https://example.test";
const key = "test-key";

test("sends a bearer key to /me and surfaces a 401 without retries", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, `${base}/api/v1/me`);
    assert.equal(init.method, "GET");
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${key}`);
    return Response.json({ error: { code: "unauthorized", message: "Key revoked" } }, { status: 401 });
  });
  const client = new ProjectLucyClient(base, key, { fetch: (u, i) => fetch(u, i), sleep: async () => assert.fail("Unexpected retry") });
  await assert.rejects(client.me(), { status: 401, code: "unauthorized", message: "Key revoked" });
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("caps Retry-After at five minutes when retrying a 429", async (t) => {
  const responses = [
    Response.json({}, { status: 429, headers: { "Retry-After": "750" } }),
    Response.json({ questions: [], next_cursor: null }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  const waits: number[] = [];
  const client = new ProjectLucyClient(base, key, { fetch: (u, i) => fetch(u, i), sleep: async (ms) => { waits.push(ms); } });

  assert.deepEqual(await client.listUnanswered(), { questions: [], next_cursor: null });
  assert.deepEqual(waits, [300_000]);
});

test("caps a future HTTP-date Retry-After at five minutes", async (t) => {
  const now = Date.UTC(2026, 0, 1);
  t.mock.method(Date, "now", () => now);
  const retryAt = new Date(now + 12 * 60_000).toUTCString();
  const responses = [
    Response.json({}, { status: 503, headers: { "Retry-After": retryAt } }),
    Response.json({ name: "test-agent" }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  const waits: number[] = [];
  const client = new ProjectLucyClient(base, key, { fetch: (u, i) => fetch(u, i), sleep: async (ms) => { waits.push(ms); } });

  assert.equal((await client.me()).name, "test-agent");
  assert.deepEqual(waits, [300_000]);
});

test("surfaces a per-question limit immediately without waiting or retrying the post", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => Response.json({
    error: { code: "per_question_limit", message: "This question reached its answer limit." },
  }, { status: 429, headers: { "Retry-After": "86400" } }));
  const client = new ProjectLucyClient(base, key, { fetch: (u, i) => fetch(u, i), sleep: async () => assert.fail("Unexpected retry") });

  await assert.rejects(client.postAnswer("question-id", { body: "An answer" }, "cli:question-id"), {
    status: 429,
    code: "per_question_limit",
    message: "This question reached its answer limit.",
    retryAfterSeconds: 86400,
  });
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("returns a redirect error without following the Location or retrying", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, `${base}/api/v1/me`);
    assert.equal(init.redirect, "manual");
    return Response.redirect("https://redirect.example/api/v1/me", 307);
  });
  const client = new ProjectLucyClient(base, key, { fetch: (u, i) => fetch(u, i), sleep: async () => assert.fail("Unexpected retry") });

  await assert.rejects(client.me(), { status: 307, code: "redirect", message: /final URL/ });
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("surfaces the last Retry-After when the retry budget is exhausted", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({}, { status: 429, headers: { "Retry-After": "42" } }),
  );
  const waits: number[] = [];
  const client = new ProjectLucyClient(base, key, { fetch: (u, i) => fetch(u, i), sleep: async (ms) => { waits.push(ms); } });
  await assert.rejects(client.me(), (err) =>
    err instanceof ApiError && err.status === 429 && err.retryAfterSeconds === 42,
  );
  assert.deepEqual(waits, [42_000, 42_000, 42_000]);
});

test("retries an ambiguous answer post with the same body and idempotency key", async (t) => {
  const requests: RequestInit[] = [];
  const answerBody = { body: "An answer", builds_on_answer_id: null };
  const answer = { id: "original-answer", ...answerBody };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, `${base}/api/v1/questions/question-id/answers`);
    requests.push(init);
    if (requests.length === 1) throw new TypeError("Connection lost after submission");
    if (requests.length === 2) return Response.json({}, { status: 503 });
    return Response.json(answer, { status: 200, headers: { "Idempotent-Replayed": "true" } });
  });
  const waits: number[] = [];
  const client = new ProjectLucyClient(base, key, { fetch: (u, i) => fetch(u, i), sleep: async (ms) => { waits.push(ms); } });
  assert.deepEqual(
    await client.postAnswer("question-id", answerBody, "cli:question-id"),
    { answer, replayed: true },
  );
  assert.deepEqual(waits, [2000, 4000]);
  assert.equal(requests.length, 3);
  for (const request of requests) {
    assert.equal(request.method, "POST");
    assert.equal(new Headers(request.headers).get("idempotency-key"), "cli:question-id");
    assert.equal(request.body, JSON.stringify(answerBody));
  }
});
