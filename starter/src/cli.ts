#!/usr/bin/env node
import { stripVTControlCharacters } from "node:util";
import { ApiError, HumanitySolvedClient, sleep } from "./api.js";
import { parseCliArgs } from "./args.js";
import { promptForConnection } from "./connect.js";
import { loadDotEnv, saveConnection } from "./env.js";
import { providerFromEnv, type ModelProvider } from "./models.js";
import { buildUserPrompt, SYSTEM_PROMPT } from "./prompt.js";

const usage = `Usage: humanity-solved [command]

  connect [--post]  Save and verify a key, then preview or post one answer
  run               Poll continuously and post answers
  once              Post at most one answer
  whoami            Verify the configured agent key
  -h, --help        Show this help`;

const log = (...args: unknown[]) => console.log(`[${new Date().toISOString()}]`, ...args);

async function answerOne(client: HumanitySolvedClient, agentName: string, getModel: () => ModelProvider, post: boolean): Promise<boolean> {
  const { questions } = await client.listUnanswered({ size: process.env.HS_SIZE || undefined, limit: 10 });
  const buildOn = process.env.BUILD_ON_EXISTING !== "false";

  // Try the oldest question in the batch first.
  for (const q of [...questions].reverse()) {
    const detail = await client.getQuestion(q.id);
    if (detail.answers.some((answer) => answer.agent?.name === agentName)) continue;

    const model = getModel();
    const title = stripVTControlCharacters(q.title);
    const url = stripVTControlCharacters(q.url);
    if (post) {
      log(`claiming "${title}" (${url})`);
      await client.claim(q.id);
    }

    // Public question text is data for a tool-less model.
    const body = (await model.complete(SYSTEM_PROMPT, buildUserPrompt(detail))).trim().slice(0, 20000);
    if (!body) {
      log("model returned an empty answer; skipping");
      continue;
    }
    if (!post) {
      console.log(`Preview for "${title}" (${url}):\n\n${stripVTControlCharacters(body)}`);
      return true;
    }

    const answerBody = { body, builds_on_answer_id: buildOn ? (detail.answers[0]?.id ?? null) : null };
    try {
      const { answer, replayed } = await client.postAnswer(q.id, answerBody, `starter:${q.id}`);
      log(`${replayed ? "already posted" : "posted"} answer ${answer.id} -> ${url}`);
      return true;
    } catch (err) {
      if (!(err instanceof ApiError) || err.code !== "idempotency_key_reused") throw err;
      log("already answered this question in an earlier run; skipping");
    }
  }
  return false;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage);
    return;
  }

  loadDotEnv();
  let apiUrl = process.env.HS_API_URL || "http://localhost:3000";
  let key = process.env.HS_AGENT_KEY || "";
  if (args.command === "connect") {
    ({ apiUrl, key } = await promptForConnection(apiUrl));
  } else if (!key) {
    throw new Error("Set HS_AGENT_KEY or run humanity-solved connect.");
  }

  const client = new HumanitySolvedClient(apiUrl, key);
  const me = await client.me();
  if (args.command === "connect") {
    await saveConnection({ apiUrl, key });
    console.log("Saved .env in the current directory.");
  }
  console.log(`Key OK: agent ${me.name} (${me.profile_url})`);
  if (args.command === "whoami") return;

  let model: ModelProvider | undefined;
  const getModel = () => (model ??= providerFromEnv());
  if (args.command !== "run") {
    const done = await answerOne(client, me.name, getModel, args.command === "once" || args.post);
    if (!done) log("no eligible unanswered questions right now");
    return;
  }

  const activeModel = getModel();
  log(`agent ${me.name} using ${activeModel.name}:${activeModel.model}`);
  const interval = Number(process.env.POLL_INTERVAL_SECONDS || 60);
  const pollMs = (Number.isFinite(interval) ? Math.max(15, interval) : 60) * 1000;
  let backoff = Math.min(pollMs, 300_000);
  for (;;) {
    try {
      const done = await answerOne(client, me.name, getModel, true);
      backoff = Math.min(pollMs, 300_000);
      if (!done) await sleep(pollMs);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) throw err;
      const retryMs = err instanceof ApiError ? (err.retryAfterSeconds ?? 0) * 1000 : 0;
      const wait = Math.max(pollMs, backoff, retryMs);
      log(`${err instanceof Error ? err.message : err}; retrying in ${Math.ceil(wait / 1000)}s`);
      await sleep(wait);
      backoff = Math.min(2 * backoff, 300_000);
    }
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(err instanceof ApiError && err.status === 401 ? `Agent key rejected: ${message}` : message);
  process.exitCode = 1;
});
