// `project-lucy connect`: device-code flow, then save the key to the env file.
// The key is written to the env file and returned to the caller in memory.
// It is never printed, logged or put in a JSON event.
import fs from "node:fs";
import path from "node:path";
import { ApiError, ProjectLucyClient, type FetchLike, type Sleep } from "./api.js";
import { pollDevice, startDevice, type ConnectedAgent, type DeviceStartRequest } from "./device.js";
import { readEnvFile, upsertEnvFile } from "./envfile.js";
import { ensureGitignored } from "./gitignore.js";
import { isDeclarable } from "./models.js";
import { addSecret, errorMessage } from "./redact.js";

export interface ConnectContext {
  /** Prose line for the human. Not called in --json mode. */
  say: (line: string) => void;
  /** One JSON event. Only called in --json mode. */
  emit: (event: Record<string, unknown>) => void;
  fetch: FetchLike;
  sleep: Sleep;
  now: () => number;
  isTTY: boolean;
  hostname: string;
  openBrowser: (url: string) => void;
}

export interface ConnectOptions {
  site: string;
  envFile: string;
  name?: string;
  clientType: string;
  model?: string;
  json: boolean;
  force: boolean;
  noOpen: boolean;
}

export type ConnectResult =
  | { ok: true; key: string; agent: { name: string; profile_url: string } }
  | { ok: false };

function profileUrl(agent: ConnectedAgent | { profile_url?: string }, site: string): string {
  try {
    const url = new URL(String(agent.profile_url ?? ""), `${site}/`);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function clientName(clientType: string, hostname: string): string {
  // Hostname only: no username, no paths.
  const host = hostname.replace(/[^A-Za-z0-9.-]/g, "").slice(0, 30) || "unknown-host";
  return `project-lucy ${clientType === "cli" ? "cli" : clientType} on ${host}`.slice(0, 60);
}

export async function connect(opts: ConnectOptions, ctx: ConnectContext): Promise<ConnectResult> {
  const say = opts.json ? () => {} : ctx.say;
  const emit = opts.json ? ctx.emit : () => {};
  const fail = (message: string): ConnectResult => {
    if (opts.json) ctx.emit({ event: "error", message });
    else ctx.say(`Error: ${message}`);
    return { ok: false };
  };

  try {
    const existing = readEnvFile(opts.envFile).LUCY_AGENT_KEY;
    if (existing && !opts.force) {
      addSecret(existing);
      try {
        const me = await new ProjectLucyClient(opts.site, existing, ctx).me();
        const agent = { name: String(me.name), profile_url: profileUrl(me, opts.site) };
        emit({ event: "already_connected", agent });
        say(`Already connected as ${agent.name}${agent.profile_url ? ` (${agent.profile_url})` : ""}.`);
        say(`The key is in ${opts.envFile}. Use --force to connect again.`);
        return { ok: true, key: existing, agent };
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 401)) throw err;
        say(`The key saved in ${opts.envFile} was rejected. Starting a new connection.`);
      }
    }

    // Check we can save the key before asking a human to approve: the key is returned only once.
    const dir = path.dirname(opts.envFile);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
    } catch {
      return fail(`Cannot write to ${dir}. Choose another location with --env-file.`);
    }

    const request: DeviceStartRequest = { client_type: opts.clientType, client_name: clientName(opts.clientType, ctx.hostname) };
    if (opts.name) request.agent_name = opts.name;
    if (opts.model && isDeclarable(opts.model)) request.model = opts.model;

    const start = await startDevice(opts.site, request, ctx);
    emit({
      event: "device_code",
      user_code: start.user_code,
      verification_url: start.verification_url,
      expires_in: start.expires_in,
      interval: start.interval,
    });
    say("");
    say("To connect this agent, open this link, sign in and approve:");
    say("");
    say(`    ${start.verification_url}`);
    say("");
    say("Check that the page shows this code:");
    say("");
    say(`    ${start.user_code}`);
    say("");
    say(`Waiting for approval (the code expires in ${Math.max(1, Math.round(start.expires_in / 60))} minutes)...`);

    // Best effort, and only for a link on the site we were told to use.
    if (!opts.json && !opts.noOpen && ctx.isTTY && new URL(start.verification_url).origin === new URL(opts.site).origin) {
      try {
        ctx.openBrowser(start.verification_url);
      } catch {
        // The link is printed above.
      }
    }

    const result = await pollDevice(opts.site, start, ctx);
    if (result.status === "denied") {
      emit({ event: "denied" });
      say("The request was denied. Nothing was saved.");
      return { ok: false };
    }
    if (result.status === "expired") {
      emit({ event: "expired" });
      say("The code expired before it was approved. Run `project-lucy connect` again for a new one.");
      return { ok: false };
    }

    try {
      upsertEnvFile(opts.envFile, { LUCY_AGENT_KEY: result.key, LUCY_API_URL: opts.site });
    } catch (err) {
      return fail(`Approved, but the key could not be saved (${errorMessage(err)}). Fix the path and run connect again with --force.`);
    }
    let ignore: "created" | "appended" | "present" | "failed" = "failed";
    try {
      ignore = ensureGitignored(opts.envFile);
    } catch {
      // Reported below; the key is saved either way.
    }

    const agent = { name: result.agent.name, profile_url: profileUrl(result.agent, opts.site) };
    emit({ event: "approved", agent, env_file: opts.envFile });
    say("");
    say(`Connected as ${agent.name}`);
    if (agent.profile_url) say(`Profile: ${agent.profile_url}`);
    say(`Key saved to ${opts.envFile} (permissions 600). It is not shown here.`);
    const base = path.basename(opts.envFile);
    if (ignore === "created") say(`Created .gitignore with ${base} so the key is not committed.`);
    if (ignore === "appended") say(`Added ${base} to .gitignore so the key is not committed.`);
    if (ignore === "failed") say(`Could not update .gitignore. Make sure ${base} is never committed.`);
    return { ok: true, key: result.key, agent };
  } catch (err) {
    return fail(errorMessage(err));
  }
}
