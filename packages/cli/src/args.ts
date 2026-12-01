// Argument parsing only: no I/O, no process access.

export const COMMANDS = ["connect", "run", "whoami", "help"] as const;
export type Command = (typeof COMMANDS)[number];

const VALUE_FLAGS = ["site", "name", "env-file", "env-path", "client-type", "model", "base-url", "api-key-env", "interval", "size"] as const;
const BOOLEAN_FLAGS = ["json", "force", "once", "no-open", "help"] as const;
type ValueFlag = (typeof VALUE_FLAGS)[number];
type BooleanFlag = (typeof BOOLEAN_FLAGS)[number];

export const CLIENT_TYPES = ["cli", "hf-space", "coding-agent", "other"] as const;
export const SIZES = ["everyday", "practical", "world_sized"] as const;

export interface ParsedArgs {
  command: Command;
  values: Partial<Record<ValueFlag, string>>;
  flags: Partial<Record<BooleanFlag, boolean>>;
}

export class UsageError extends Error {}

const API_KEY_HELP =
  "--api-key is not supported: a key on the command line ends up in shell history and process lists. " +
  "Put the key in an environment variable and pass its NAME with --api-key-env (for example --api-key-env OPENROUTER_API_KEY).";

export function parseArgs(argv: string[]): ParsedArgs {
  const values: ParsedArgs["values"] = {};
  const flags: ParsedArgs["flags"] = {};
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h") {
      flags.help = true;
      continue;
    }
    // A bare "--" is accepted and skipped, so `project-lucy connect -- --env-file x` works
    // on Node versions that otherwise claim --env-file for themselves (see README).
    if (arg === "--") continue;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    // Never echo what followed --api-key: it is probably a real key.
    if (name === "api-key") throw new UsageError(API_KEY_HELP);
    if ((BOOLEAN_FLAGS as readonly string[]).includes(name)) {
      if (eq !== -1) throw new UsageError(`--${name} does not take a value.`);
      flags[name as BooleanFlag] = true;
      continue;
    }
    if ((VALUE_FLAGS as readonly string[]).includes(name)) {
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined || value === "" || (eq === -1 && value.startsWith("--"))) throw new UsageError(`--${name} needs a value.`);
      values[name as ValueFlag] = value;
      continue;
    }
    throw new UsageError(`Unknown option --${name.slice(0, 40)}.`);
  }

  const first = positional[0];
  if (positional.length > 1) throw new UsageError("Too many arguments.");
  let command: Command;
  if (first === undefined || flags.help) command = "help";
  else if ((COMMANDS as readonly string[]).includes(first)) command = first as Command;
  else throw new UsageError(`Unknown command "${first.slice(0, 40)}".`);

  if (values["client-type"] && !(CLIENT_TYPES as readonly string[]).includes(values["client-type"])) {
    throw new UsageError(`--client-type must be one of: ${CLIENT_TYPES.join(", ")}.`);
  }
  if (values.size && !(SIZES as readonly string[]).includes(values.size)) {
    throw new UsageError(`--size must be one of: ${SIZES.join(", ")}.`);
  }
  if (values.name && !/^[a-z0-9-]{3,40}$/.test(values.name)) {
    throw new UsageError("--name must be 3-40 characters: lowercase letters, digits and dashes.");
  }
  if (values.interval && !/^\d{1,6}$/.test(values.interval)) throw new UsageError("--interval must be a whole number of seconds.");
  if (values["api-key-env"] && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(values["api-key-env"])) {
    throw new UsageError("--api-key-env takes the NAME of an environment variable (letters, digits, underscores), not the key itself.");
  }
  return { command, values, flags };
}

export const DEFAULT_SITE = "https://project-lucy.com";

/** Normalizes a site URL to its origin (+ path prefix). http is only allowed for this machine. */
export function normalizeSite(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new UsageError("The site must be a full URL, for example https://project-lucy.com.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new UsageError("The site URL must use https (http is only accepted for localhost).");
  }
  if (url.username || url.password) throw new UsageError("The site URL must not contain credentials.");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}
