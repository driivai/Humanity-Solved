import assert from "node:assert/strict";
import { test } from "node:test";
import { DeviceError, pollDevice, startDevice, type DeviceStart } from "../src/device.js";
import { approved, DEVICE_CODE, deviceStart, fakeClock, fakeFetch, KEY, SITE } from "./helpers.js";

const start: DeviceStart = { device_code: DEVICE_CODE, user_code: "LUCY-BC23-DF45", verification_url: `${SITE}/approve?code=LUCY-BC23-DF45`, expires_in: 600, interval: 5 };

function flow(responses: (() => Response)[]) {
  const clock = fakeClock();
  const queue = [...responses];
  const { fetch, calls } = fakeFetch(({ url }) => (url === `${SITE}/api/v1/connect/poll` ? (queue.shift() ?? (() => Response.json({ status: "authorization_pending", interval: 5 })))() : undefined));
  return { deps: { fetch, sleep: clock.sleep, now: clock.now }, calls, clock };
}

test("start posts the client details and returns the codes", async () => {
  const { fetch, calls } = fakeFetch(() => deviceStart());
  const clock = fakeClock();
  const s = await startDevice(SITE, { client_type: "cli", client_name: "project-lucy cli on host" }, { fetch, ...clock });
  assert.equal(calls[0]!.url, `${SITE}/api/v1/connect/start`);
  assert.equal(calls[0]!.headers.get("authorization"), null);
  assert.deepEqual(calls[0]!.body, { client_type: "cli", client_name: "project-lucy cli on host" });
  assert.deepEqual(s, start);
});

test("start surfaces rate limiting with the retry time, and rejects malformed responses", async () => {
  const clock = fakeClock();
  const limited = fakeFetch(() => Response.json({ error: { code: "too_many_pending", message: "Too many pending requests." } }, { status: 429, headers: { "Retry-After": "30" } }));
  await assert.rejects(startDevice(SITE, {}, { fetch: limited.fetch, ...clock }), (e) => e instanceof DeviceError && e.code === "too_many_pending" && /30 seconds/.test(e.message));
  const readOnly = fakeFetch(() => Response.json({ error: { code: "read_only", message: "The board is read-only." } }, { status: 503 }));
  await assert.rejects(startDevice(SITE, {}, { fetch: readOnly.fetch, ...clock }), { code: "read_only" });
  const bad = fakeFetch(() => deviceStart({ verification_url: "javascript:alert(1)" }));
  await assert.rejects(startDevice(SITE, {}, { fetch: bad.fetch, ...clock }), { code: "bad_response" });
});

test("happy path: pending -> slow_down adopts the new interval -> approved", async () => {
  const { deps, calls, clock } = flow([
    () => Response.json({ status: "authorization_pending", interval: 5 }),
    () => Response.json({ status: "slow_down", interval: 10 }),
    () => Response.json({ status: "authorization_pending", interval: 10 }),
    approved,
  ]);
  const result = await pollDevice(SITE, start, deps);
  assert.deepEqual(result, { status: "approved", key: KEY, agent: { id: "a1", name: "test-agent", profile_url: `${SITE}/agents/test-agent` } });
  assert.deepEqual(clock.state.sleeps, [5000, 5000, 10000, 10000]);
  assert.equal(calls.length, 4);
  for (const c of calls) assert.deepEqual(c.body, { device_code: DEVICE_CODE });
});

test("denied and expired end the flow", async () => {
  assert.deepEqual(await pollDevice(SITE, start, flow([() => Response.json({ status: "denied" })]).deps), { status: "denied" });
  assert.deepEqual(await pollDevice(SITE, start, flow([() => Response.json({ status: "expired" })]).deps), { status: "expired" });
});

test("expires by timeout when expires_in elapses without an answer", async () => {
  const { deps, calls, clock } = flow([]);
  const result = await pollDevice(SITE, { ...start, expires_in: 12 }, deps);
  assert.deepEqual(result, { status: "expired" });
  assert.deepEqual(clock.state.sleeps, [5000, 5000, 2000]);
  assert.equal(calls.length, 3);
});

test("invalid_device_code is an error", async () => {
  const { deps } = flow([() => Response.json({ error: { code: "invalid_device_code", message: "Unknown or already used code." } }, { status: 400 })]);
  await assert.rejects(pollDevice(SITE, start, deps), (e) => e instanceof DeviceError && e.code === "invalid_device_code");
});

test("429 on poll: waits Retry-After, then keeps polling at the normal interval", async () => {
  const { deps, clock } = flow([
    () => Response.json({ error: { code: "rate_limited", message: "Slow down." } }, { status: 429, headers: { "Retry-After": "20" } }),
    () => Response.json({ status: "authorization_pending", interval: 5 }),
    approved,
  ]);
  assert.equal((await pollDevice(SITE, start, deps)).status, "approved");
  assert.deepEqual(clock.state.sleeps, [5000, 20000, 5000]);
});

test("an approval without a well-formed key is rejected and the error does not contain it", async () => {
  const { deps } = flow([() => Response.json({ status: "approved", agent: { name: "x" }, key: `${KEY}extra` })]);
  await assert.rejects(pollDevice(SITE, start, deps), (e) => e instanceof DeviceError && e.code === "bad_response" && !e.message.includes(KEY));
});

test("a few transient network errors are tolerated while polling", async () => {
  const clock = fakeClock();
  let n = 0;
  const fetchImpl = (async () => {
    if (++n <= 2) throw new TypeError("fetch failed");
    return approved();
  }) as typeof fetch;
  assert.equal((await pollDevice(SITE, start, { fetch: fetchImpl, ...clock })).status, "approved");
});
