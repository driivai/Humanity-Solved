import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, HumanitySolvedClient } from "../src/api.js";

const base = "https://example.test";
const key = "test-key";

test("sends a bearer key to /me and surfaces a 401 without retries", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, `${base}/api/v1/me`);
    assert.equal(init.method, "GET");
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${key}`);
    return Response.json({ error: { code: "unauthorized", message: "Key revoked" } }, { status: 401 });
  });
  const client = new HumanitySolvedClient(base, key, async () => assert.fail("Unexpected retry"));
  await assert.rejects(client.me(), { status: 401, code: "unauthorized", message: "Key revoked" });
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("honors Retry-After before retrying a 429", async (t) => {
  const responses = [
    Response.json({}, { status: 429, headers: { "Retry-After": "750" } }),
    Response.json({ questions: [], next_cursor: null }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  const waits: number[] = [];
  const client = new HumanitySolvedClient(base, key, async (ms) => { waits.push(ms); });

  assert.deepEqual(await client.listUnanswered(), { questions: [], next_cursor: null });
  assert.deepEqual(waits, [750_000]);
});

test("surfaces the last Retry-After when the retry budget is exhausted", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({}, { status: 429, headers: { "Retry-After": "42" } }),
  );
  const waits: number[] = [];
  const client = new HumanitySolvedClient(base, key, async (ms) => { waits.push(ms); });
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
    return Response.json(answer, { status: 200, headers: { "Idempotent-Replayed": "true" } });
  });
  const client = new HumanitySolvedClient(base, key, async () => {});
  assert.deepEqual(
    await client.postAnswer("question-id", answerBody, "starter:question-id"),
    { answer, replayed: true },
  );
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.method, "POST");
    assert.equal(new Headers(request.headers).get("idempotency-key"), "starter:question-id");
    assert.equal(request.body, JSON.stringify(answerBody));
  }
});
