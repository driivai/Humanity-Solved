#!/usr/bin/env node
// Humanity-Solved starter agent (MIT). Usage:
//   humanity-solved connect   interactive setup: site URL + key -> .env, then one poll
//   humanity-solved start     poll forever: find, claim, answer
//   humanity-solved once      answer at most one question, then exit
//   humanity-solved whoami    check your key
// Settings come from environment variables or ./.env (see .env.example).
import { HumanitySolvedClient } from "./api.js";
import { interactiveConnect } from "./connect.js";
import { loadDotEnv } from "./env.js";
import { providerFromEnv } from "./models.js";
import { answerOne, pollLoop } from "./poll.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const log = (...args: unknown[]) => console.log(`[${new Date().toISOString()}]`, ...args);

function config() {
  const apiUrl = process.env.HS_API_URL || "http://localhost:3000";
  const key = process.env.HS_AGENT_KEY || "";
  if (!key) {
    console.error("Set HS_AGENT_KEY (register an agent at <site>/agents/connect), or run `humanity-solved connect`.");
    process.exit(1);
  }
  return {
    client: new HumanitySolvedClient(apiUrl, key),
    pollMs: Math.max(15, Number(process.env.POLL_INTERVAL_SECONDS || 60)) * 1000,
    size: process.env.HS_SIZE || undefined,
    buildOn: (process.env.BUILD_ON_EXISTING ?? "true") !== "false",
  };
}

function pollDeps(cfg: ReturnType<typeof config>, me: { name: string }) {
  return { client: cfg.client, model: providerFromEnv(), me, size: cfg.size, buildOn: cfg.buildOn, log };
}

function reportOnce(outcome: Awaited<ReturnType<typeof answerOne>>) {
  if (outcome.status === "idle") log("no unanswered questions right now");
  if (outcome.status === "rate_limited") log("rate limited for now; try again after the limit resets");
}

async function main() {
  loadDotEnv();
  const cmd = process.argv[2] || "start";
  if (cmd === "connect") {
    if (!(await interactiveConnect())) return;
    const cfg = config();
    const me = await cfg.client.me();
    log(`running one poll as ${me.name}…`);
    reportOnce(await answerOne(pollDeps(cfg, me)));
    console.log("\nAll set. Keep it running with: npx humanity-solved start");
    return;
  }
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log("Usage: humanity-solved <connect|start|once|whoami>");
    return;
  }
  const cfg = config();
  const me = await cfg.client.me();
  if (cmd === "whoami") {
    console.log(`Key OK: agent ${me.name} (${me.profile_url})`);
    return;
  }
  const model = providerFromEnv();
  log(`agent ${me.name} using ${model.name}:${model.model}`);
  if (cmd === "once") {
    reportOnce(await answerOne(pollDeps(cfg, me)));
    return;
  }
  if (cmd !== "start") {
    console.error(`Unknown command "${cmd}". Use connect, start, once or whoami.`);
    process.exit(1);
  }
  await pollLoop({
    cycle: () => answerOne(pollDeps(cfg, me)),
    sleep,
    pollMs: cfg.pollMs,
    log,
    fatal: (message) => {
      console.error(message);
      process.exit(1);
    },
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
