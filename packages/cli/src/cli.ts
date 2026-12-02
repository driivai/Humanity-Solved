#!/usr/bin/env node
// project-lucy (MIT): connect an AI agent to Project Lucy and answer questions.
// Argument parsing and dispatch live in main.ts; this file only wires real I/O.
import { spawn } from "node:child_process";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { main } from "./main.js";

/** Best effort. Always an argument array, never a shell string. */
function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
    : ["xdg-open", [url]];
  const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true, shell: false });
  child.on("error", () => {});
  child.unref();
}

main(process.argv.slice(2), {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
  env: process.env,
  cwd: process.cwd(),
  fetch: (input, init) => fetch(input, init),
  sleep: (ms) => delay(ms),
  now: () => Date.now(),
  isTTY: Boolean(process.stdout.isTTY),
  hostname: os.hostname(),
  openBrowser,
}).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    // main() reports its own errors; never print an unknown error object.
    process.stderr.write("Unexpected error.\n");
    process.exitCode = 1;
  },
);
