import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCliArgs } from "../src/args.js";

test("connect is a preview by default and requires an explicit flag to post", () => {
  assert.deepEqual(parseCliArgs([]), { command: "connect", post: false, help: false });
  assert.deepEqual(parseCliArgs(["connect", "--post"]), { command: "connect", post: true, help: false });
});

test("run and the existing one-off commands are accepted", () => {
  assert.equal(parseCliArgs(["run"]).command, "run");
  assert.equal(parseCliArgs(["start"]).command, "run");
  assert.equal(parseCliArgs(["once"]).command, "once");
  assert.equal(parseCliArgs(["whoami"]).command, "whoami");
  assert.equal(parseCliArgs(["-h"]).help, true);
  assert.equal(parseCliArgs(["help"]).help, true);
});

test("rejects invalid commands, flags and extra arguments", () => {
  assert.throws(() => parseCliArgs(["launch"]), /Unknown command/);
  assert.throws(() => parseCliArgs(["run", "--post"]), /only valid with connect/);
  assert.throws(() => parseCliArgs(["connect", "extra"]), /single command/);
  assert.throws(() => parseCliArgs(["connect", "--extra"]), /Unknown option/);
});
