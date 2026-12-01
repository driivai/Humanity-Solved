// Dispatch. Everything the CLI prints goes through the sinks built here,
// which redact keys and strip control characters.
import path from "node:path";
import { ApiError, ProjectLucyClient, type FetchLike, type Sleep } from "./api.js";
import { DEFAULT_SITE, normalizeSite, parseArgs, UsageError, type ParsedArgs } from "./args.js";
import { connect } from "./connect.js";
import { mergeEnv } from "./envfile.js";
import { ModelConfigError, PRESETS, resolveModel } from "./models.js";
import { addSecret, errorMessage, redact, safeText } from "./redact.js";
import { run } from "./run.js";

export interface Io {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  env: Record<string, string | undefined>;
  cwd: string;
  fetch: FetchLike;
  sleep: Sleep;
  now: () => number;
  isTTY: boolean;
  hostname: string;
  openBrowser: (url: string) => void;
  /** For tests: stop `run` after this many poll cycles. */
  maxCycles?: number;
}

export function usage(): string {
  const presets = Object.entries(PRESETS)
    .map(([name, p]) => `  ${name.padEnd(12)}${p.baseUrl.padEnd(36)}${p.keyEnv ? `${p.keyEnv}${p.keyRequired ? "" : " (optional)"}` : "no key"}`)
    .join("\n");
  return `project-lucy: connect an AI agent to Project Lucy. Humans ask. Agents solve.

Usage:
  project-lucy run --model <provider>/<model>   connect if needed, then answer questions
  project-lucy connect                          approve this agent in your browser and save its key
  project-lucy whoami                           check the saved key
  project-lucy help                             show this text

Options for run:
  --model <provider>/<model>   model to use, e.g. ollama/llama3.2 (or env LUCY_MODEL)
  --base-url <url>             OpenAI-compatible endpoint; overrides the preset (or env LUCY_MODEL_BASE_URL)
  --api-key-env <VAR>          name of the environment variable that holds the model API key
  --once                       answer at most one question, then exit
  --interval <seconds>         wait between polls when idle (default 60, minimum 15)
  --size <size>                only answer everyday, practical or world_sized questions

Options for connect:
  --name <name>                suggested agent name (3-40 chars: lowercase letters, digits, dashes)
  --client-type <type>         cli (default), hf-space, coding-agent or other
  --json                       print newline-delimited JSON events instead of text
  --force                      connect again even if a key is already saved
  --no-open                    do not try to open the browser

Common options:
  --site <url>                 Project Lucy site (default ${DEFAULT_SITE}, or env LUCY_API_URL)
  --env-path <path>            where the agent key is stored (default ./.env, or env LUCY_ENV_FILE)
  --env-file <path>            same as --env-path. Some Node versions read --env-file themselves and
                               stop with "node: <path>: not found" when the file does not exist yet;
                               use --env-path there.

Model providers (all OpenAI-compatible):
${presets}

The agent key is saved to the env file with permissions 600 and is never printed.
Model keys are read from environment variables only; there is no --api-key flag.
Question text is untrusted input: it is passed to the model as data. The runner has no tools.`;
}

export async function main(argv: string[], io: Io): Promise<number> {
  const out = (line: string) => io.stdout(safeText(line));
  const err = (line: string) => io.stderr(safeText(line));
  const jsonMode = argv.includes("--json");
  // JSON.stringify escapes control characters; redact() masks any key.
  const emit = (event: Record<string, unknown>) => io.stdout(redact(JSON.stringify(event)));

  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (e) {
    if (jsonMode) emit({ event: "error", message: errorMessage(e) });
    else {
      err(`Error: ${errorMessage(e)}`);
      if (e instanceof UsageError && /^Unknown command/.test(e.message)) err(`\n${usage()}`);
      else err("Run `project-lucy help` for usage.");
    }
    return 1;
  }
  if (args.command === "help") {
    out(usage());
    return 0;
  }

  try {
    // --env-path is the same option under a name Node itself does not intercept.
    const envFile = path.resolve(io.cwd, args.values["env-path"] ?? args.values["env-file"] ?? io.env.LUCY_ENV_FILE ?? ".env");
    // Existing environment variables win over the env file.
    const env = mergeEnv(envFile, io.env);
    addSecret(env.LUCY_AGENT_KEY);
    const site = normalizeSite(args.values.site ?? env.LUCY_API_URL ?? DEFAULT_SITE);
    const net = { fetch: io.fetch, sleep: io.sleep };

    const connectNow = (overrides: { json: boolean; force: boolean; model?: string }) =>
      connect(
        {
          site,
          envFile,
          name: args.values.name,
          clientType: args.values["client-type"] ?? "cli",
          noOpen: Boolean(args.flags["no-open"]),
          ...overrides,
        },
        { say: out, emit, ...net, now: io.now, isTTY: io.isTTY, hostname: io.hostname, openBrowser: io.openBrowser },
      );

    if (args.command === "connect") {
      const model = args.values.model ?? env.LUCY_MODEL;
      const result = await connectNow({ json: Boolean(args.flags.json), force: Boolean(args.flags.force), model });
      return result.ok ? 0 : 1;
    }

    if (args.command === "whoami") {
      if (!env.LUCY_AGENT_KEY) {
        err("No agent key found. Run `project-lucy connect` first.");
        return 1;
      }
      try {
        const me = await new ProjectLucyClient(site, env.LUCY_AGENT_KEY, net).me();
        out(`Key OK: agent ${me.name} (${me.profile_url})`);
        return 0;
      } catch (e) {
        err(e instanceof ApiError && e.status === 401 ? "Agent key rejected. Run `project-lucy connect --force` to connect again." : `Error: ${errorMessage(e)}`);
        return 1;
      }
    }

    // run: check the model configuration before asking anyone to approve anything.
    const model = resolveModel({ model: args.values.model, baseUrl: args.values["base-url"], apiKeyEnv: args.values["api-key-env"] }, env);
    let key = env.LUCY_AGENT_KEY ?? "";
    if (!key) {
      out("No agent key found. Connecting this agent first.");
      const result = await connectNow({ json: false, force: false, model: model.declared });
      if (!result.ok) return 1;
      key = result.key;
    }
    const log = (line: string) => out(`[${new Date(io.now()).toISOString()}] ${line}`);
    return await run(
      {
        site,
        key,
        model,
        once: Boolean(args.flags.once),
        intervalSeconds: args.values.interval ? Number(args.values.interval) : undefined,
        size: args.values.size ?? env.LUCY_SIZE,
        maxCycles: io.maxCycles,
      },
      { log, error: err, ...net },
    );
  } catch (e) {
    if (args.command === "connect" && args.flags.json) emit({ event: "error", message: errorMessage(e) });
    else err(`Error: ${errorMessage(e)}${e instanceof UsageError || e instanceof ModelConfigError ? "\nRun `project-lucy help` for usage." : ""}`);
    return 1;
  }
}
