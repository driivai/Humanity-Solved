import { parseArgs } from "node:util";

export function parseCliArgs(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      post: { type: "boolean" },
    },
  });
  const [requested = "connect"] = positionals;
  const command = requested === "start" ? "run" : requested === "help" ? "connect" : requested;
  if (positionals.length > 1) throw new Error("Expected a single command.");
  if (command !== "connect" && command !== "run" && command !== "once" && command !== "whoami") {
    throw new Error(`Unknown command "${command}". Use connect, run, once or whoami.`);
  }
  if (values.post && command !== "connect") throw new Error("--post is only valid with connect.");
  return { command, post: values.post ?? false, help: values.help === true || requested === "help" };
}
