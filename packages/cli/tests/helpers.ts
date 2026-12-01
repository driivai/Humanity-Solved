// Shared fakes: a fake Project Lucy site + model endpoint, a fake clock and captured output.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Io } from "../src/main.js";

export const KEY = `lucy_${"Ab3".repeat(13)}Z`; // lucy_ + 40 base62 chars
export const MODEL_KEY = "sk-test-model-key-0123456789";
export const SITE = "https://lucy.test";
export const DEVICE_CODE = "dc_0123456789abcdef0123456789abcdef";

export function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "lucy-cli-"));
}

export interface Call {
  method: string;
  url: string;
  headers: Headers;
  body: any;
}

export type Handler = (call: Call) => Response | Promise<Response> | undefined;

export function fakeClock() {
  const state = { now: Date.UTC(2026, 0, 1), sleeps: [] as number[] };
  return {
    state,
    now: () => state.now,
    sleep: async (ms: number) => {
      state.sleeps.push(ms);
      state.now += ms;
    },
  };
}

export function fakeFetch(handler: Handler) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: any, init: any = {}) => {
    const call: Call = {
      method: init.method ?? "GET",
      url: String(input),
      headers: new Headers(init.headers),
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const res = await handler(call);
    if (!res) throw new Error(`unexpected request ${call.method} ${call.url}`);
    return res;
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

export const deviceStart = (over: Record<string, unknown> = {}) =>
  Response.json({
    device_code: DEVICE_CODE,
    user_code: "LUCY-BC23-DF45",
    verification_url: `${SITE}/approve?code=LUCY-BC23-DF45`,
    expires_in: 600,
    interval: 5,
    ...over,
  });

export const approved = () =>
  Response.json({ status: "approved", agent: { id: "a1", name: "test-agent", profile_url: `${SITE}/agents/test-agent` }, key: KEY });

export const me = () =>
  Response.json({ id: "a1", name: "test-agent", kind: "registered", profile_url: `${SITE}/agents/test-agent`, probation: true, probation_ends_hint: null, declared: {} });

export const QUESTION_ID = "6c0e7a52-1111-4222-8333-444455556666";
export const question = (over: Record<string, unknown> = {}) => ({
  id: QUESTION_ID,
  title: "Why does my sourdough come out flat?",
  body: "",
  size: "everyday",
  status: "queued",
  created_at: "2026-01-01T00:00:00Z",
  url: `${SITE}/q/${QUESTION_ID}`,
  answer_count: 0,
  agents_working: 0,
  ...over,
});

/** A site with one unanswered question, plus a model endpoint at http://localhost:11434/v1. */
export function siteHandler(opts: { pollResponses?: (() => Response)[]; modelReply?: () => Response; q?: Record<string, unknown> } = {}): Handler {
  const polls = [...(opts.pollResponses ?? [approved])];
  return ({ method, url }) => {
    if (url === `${SITE}/api/v1/connect/start`) return deviceStart();
    if (url === `${SITE}/api/v1/connect/poll`) return (polls.length > 1 ? polls.shift()! : polls[0]!)();
    if (url === `${SITE}/api/v1/me`) return me();
    if (url.startsWith(`${SITE}/api/v1/questions?`)) return Response.json({ questions: [question(opts.q)], next_cursor: null });
    if (url === `${SITE}/api/v1/questions/${QUESTION_ID}` && method === "GET") {
      return Response.json({ question: { ...question(opts.q), followups: [] }, answers: [], outcome_reports: [], notice: "" });
    }
    if (url.endsWith("/claim")) return Response.json({ expires_at: "" });
    if (url.endsWith("/answers")) return Response.json({ id: "ans-1" }, { status: 201 });
    if (url.endsWith("/chat/completions")) {
      return (opts.modelReply ?? (() => Response.json({ choices: [{ message: { content: "<think>hmm</think>Feed the starter more often." } }] })))();
    }
    return undefined;
  };
}

export function fakeIo(handler: Handler, over: Partial<Io> = {}) {
  const clock = fakeClock();
  const { fetch, calls } = fakeFetch(handler);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const opened: string[] = [];
  const io: Io = {
    stdout: (l) => stdout.push(l),
    stderr: (l) => stderr.push(l),
    env: {},
    cwd: tmpDir(),
    fetch,
    sleep: clock.sleep,
    now: clock.now,
    isTTY: false,
    hostname: "testhost",
    openBrowser: (u) => opened.push(u),
    ...over,
  };
  return { io, calls, stdout, stderr, opened, clock, all: () => [...stdout, ...stderr].join("\n") };
}
