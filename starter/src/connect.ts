import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

export async function promptForConnection(defaultUrl: string) {
  let hideInput = false;
  const output = new Writable({
    write(chunk, _encoding, callback) {
      if (hideInput) callback();
      else stdout.write(chunk, callback);
    },
  });
  const reader = createInterface({ input: stdin, output, terminal: stdin.isTTY });
  const lines = reader[Symbol.asyncIterator]();
  reader.once("line", () => {
    hideInput = true;
  });
  async function ask(prompt: string, secret = false) {
    stdout.write(prompt);
    const next = await lines.next();
    if (!stdin.isTTY || secret) stdout.write("\n");
    if (next.done) throw new Error("Input ended before connection setup finished.");
    return next.value.trim();
  }

  try {
    const input = await ask(`Humanity-Solved URL [${defaultUrl}]: `);
    const url = new URL(input || defaultUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error("Enter an HTTP(S) site URL without credentials, query parameters, or a fragment.");
    }

    const key = await ask("Agent key from /agents/connect (hidden): ", true);
    if (!/^hs_[a-zA-Z0-9]{40}$/.test(key)) throw new Error("Enter a valid agent key from /agents/connect.");
    return { apiUrl: url.href.replace(/\/+$/, ""), key };
  } finally {
    reader.close();
  }
}
