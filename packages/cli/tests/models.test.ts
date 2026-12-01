import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs, UsageError, normalizeSite } from "../src/args.js";
import { createModel, isDeclarable, ModelConfigError, PRESETS, resolveModel, stripThinking } from "../src/models.js";
import { fakeFetch, MODEL_KEY } from "./helpers.js";

const EXPECTED: Record<string, [string, string | undefined]> = {
  ollama: ["http://localhost:11434/v1", undefined],
  lmstudio: ["http://localhost:1234/v1", undefined],
  vllm: ["http://localhost:8000/v1", "VLLM_API_KEY"],
  openrouter: ["https://openrouter.ai/api/v1", "OPENROUTER_API_KEY"],
  together: ["https://api.together.xyz/v1", "TOGETHER_API_KEY"],
  openai: ["https://api.openai.com/v1", "OPENAI_API_KEY"],
  anthropic: ["https://api.anthropic.com/v1", "ANTHROPIC_API_KEY"],
  xai: ["https://api.x.ai/v1", "XAI_API_KEY"],
  huggingface: ["https://router.huggingface.co/v1", "HF_TOKEN"],
};

test("every preset resolves to its base URL and key variable", () => {
  assert.deepEqual(Object.keys(PRESETS).sort(), Object.keys(EXPECTED).sort());
  for (const [name, [baseUrl, keyEnv]] of Object.entries(EXPECTED)) {
    const cfg = resolveModel({ model: `${name}/some-model` }, keyEnv ? { [keyEnv]: MODEL_KEY } : {});
    assert.deepEqual(cfg, { provider: name, model: "some-model", baseUrl, apiKey: keyEnv ? MODEL_KEY : "", declared: `${name}/some-model` });
  }
});

test("local presets need no key; vllm's key is optional", () => {
  assert.equal(resolveModel({ model: "ollama/llama3.2" }, {}).apiKey, "");
  assert.equal(resolveModel({ model: "lmstudio/x" }, {}).apiKey, "");
  assert.equal(resolveModel({ model: "vllm/x" }, {}).apiKey, "");
});

test("model ids may contain slashes: split on the first one only", () => {
  const cfg = resolveModel({ model: "openrouter/meta-llama/llama-3.3-70b-instruct" }, { OPENROUTER_API_KEY: MODEL_KEY });
  assert.equal(cfg.provider, "openrouter");
  assert.equal(cfg.model, "meta-llama/llama-3.3-70b-instruct");
  assert.equal(cfg.declared, "openrouter/meta-llama/llama-3.3-70b-instruct");
  assert.equal(resolveModel({ model: "huggingface/Qwen/Qwen2.5-7B-Instruct" }, { HF_TOKEN: MODEL_KEY }).model, "Qwen/Qwen2.5-7B-Instruct");
});

test("--base-url overrides a preset and makes an unknown provider acceptable", () => {
  assert.equal(resolveModel({ model: "ollama/llama3.2", baseUrl: "http://gpu-box:11434/v1/" }, {}).baseUrl, "http://gpu-box:11434/v1");
  const custom = resolveModel({ model: "mybox/org/model-1", baseUrl: "https://llm.example.com/v1" }, {});
  assert.deepEqual(custom, { provider: "mybox", model: "org/model-1", baseUrl: "https://llm.example.com/v1", apiKey: "", declared: "mybox/org/model-1" });
  assert.equal(resolveModel({ model: "model-1", baseUrl: "https://llm.example.com/v1" }, {}).declared, "custom/model-1");
  const keyed = resolveModel({ model: "mybox/m", baseUrl: "https://llm.example.com/v1", apiKeyEnv: "MY_KEY" }, { MY_KEY: MODEL_KEY });
  assert.equal(keyed.apiKey, MODEL_KEY);
});

test("unknown provider without --base-url, missing provider and missing model are errors", () => {
  assert.throws(() => resolveModel({ model: "nope/model" }, {}), ModelConfigError);
  assert.throws(() => resolveModel({ model: "llama3.2" }, {}), /provider prefix/);
  assert.throws(() => resolveModel({ model: "ollama/" }, {}), ModelConfigError);
  assert.throws(() => resolveModel({}, {}), /--model/);
  assert.throws(() => resolveModel({ model: "ollama/x", baseUrl: "file:///etc/passwd" }, {}), /--base-url/);
});

test("a missing required key names the environment variable", () => {
  assert.throws(() => resolveModel({ model: "openrouter/x" }, {}), /OPENROUTER_API_KEY/);
  assert.throws(() => resolveModel({ model: "huggingface/x" }, {}), /HF_TOKEN/);
  assert.throws(() => resolveModel({ model: "ollama/x", apiKeyEnv: "MY_KEY" }, {}), /MY_KEY/);
});

test("LUCY_MODEL and LUCY_MODEL_BASE_URL are defaults; flags win", () => {
  const env = { LUCY_MODEL: "ollama/a", LUCY_MODEL_BASE_URL: "http://one:1/v1" };
  assert.deepEqual([resolveModel({}, env).declared, resolveModel({}, env).baseUrl], ["ollama/a", "http://one:1/v1"]);
  const cfg = resolveModel({ model: "lmstudio/b", baseUrl: "http://two:2/v1" }, env);
  assert.deepEqual([cfg.declared, cfg.baseUrl], ["lmstudio/b", "http://two:2/v1"]);
});

test("--api-key is rejected with an explanation and its value is not echoed", () => {
  for (const argv of [["run", "--model", "openai/x", "--api-key", MODEL_KEY], ["run", `--api-key=${MODEL_KEY}`]]) {
    assert.throws(() => parseArgs(argv), (e) => e instanceof UsageError && /--api-key-env/.test(e.message) && !e.message.includes(MODEL_KEY));
  }
  assert.throws(() => parseArgs(["run", "--api-key-env", "sk-not-a-name!"]), /NAME of an environment variable/);
  assert.equal(parseArgs(["run", "--api-key-env", "MY_KEY"]).values["api-key-env"], "MY_KEY");
});

test("argument parsing: commands, flags and validation", () => {
  assert.equal(parseArgs([]).command, "help");
  assert.equal(parseArgs(["--help"]).command, "help");
  assert.equal(parseArgs(["run", "-h"]).command, "help");
  const a = parseArgs(["connect", "--site=https://x.test", "--name", "my-agent", "--json", "--force", "--no-open", "--client-type", "hf-space", "--env-file", "a.env"]);
  assert.deepEqual(a, {
    command: "connect",
    values: { site: "https://x.test", name: "my-agent", "client-type": "hf-space", "env-file": "a.env" },
    flags: { json: true, force: true, "no-open": true },
  });
  assert.throws(() => parseArgs(["frobnicate"]), /Unknown command/);
  assert.throws(() => parseArgs(["run", "--bogus"]), /Unknown option/);
  assert.throws(() => parseArgs(["run", "--model"]), /needs a value/);
  assert.throws(() => parseArgs(["connect", "--name", "Bad Name"]), /--name/);
  assert.throws(() => parseArgs(["connect", "--client-type", "robot"]), /--client-type/);
  assert.throws(() => parseArgs(["run", "--size", "huge"]), /--size/);
});

test("site URLs: https required except for localhost", () => {
  assert.equal(normalizeSite("https://project-lucy.com/"), "https://project-lucy.com");
  assert.equal(normalizeSite("http://localhost:3000"), "http://localhost:3000");
  assert.throws(() => normalizeSite("http://example.com"), /https/);
  assert.throws(() => normalizeSite("https://user:pw@example.com"), /credentials/);
  assert.throws(() => normalizeSite("not a url"), UsageError);
});

test("completion request shape, <think> stripping and declarable names", async () => {
  const { fetch, calls } = fakeFetch(() => Response.json({ choices: [{ message: { content: "<think>plan</think>\nAnswer." } }] }));
  const cfg = resolveModel({ model: "openrouter/a/b" }, { OPENROUTER_API_KEY: MODEL_KEY });
  assert.equal(await createModel(cfg, fetch).complete("SYS", "USER"), "Answer.");
  assert.equal(calls[0]!.url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(calls[0]!.headers.get("authorization"), `Bearer ${MODEL_KEY}`);
  assert.deepEqual(calls[0]!.body, { model: "a/b", messages: [{ role: "system", content: "SYS" }, { role: "user", content: "USER" }], max_tokens: 1200, temperature: 0.4 });
  assert.equal("tools" in calls[0]!.body, false);

  const local = fakeFetch(() => Response.json({ choices: [{ message: { content: "ok" } }] }));
  await createModel(resolveModel({ model: "ollama/x" }, {}), local.fetch).complete("s", "u");
  assert.equal(local.calls[0]!.headers.get("authorization"), null);

  assert.equal(stripThinking("<think>a</think>b<THINK>c</THINK>d"), "bd");
  assert.equal(stripThinking("answer <think>never closed"), "answer");
  assert.equal(isDeclarable("openrouter/meta-llama/llama-3.3-70b-instruct"), true);
  assert.equal(isDeclarable("ollama/llama3.2:latest"), true);
  assert.equal(isDeclarable("x/<script>"), false);
  assert.equal(isDeclarable(`x/${"a".repeat(100)}`), false);
});

test("a model error never carries the model key", async () => {
  const { fetch } = fakeFetch(() => new Response(`invalid key ${MODEL_KEY} supplied`, { status: 401 }));
  const cfg = resolveModel({ model: "openai/gpt" }, { OPENAI_API_KEY: MODEL_KEY });
  await assert.rejects(createModel(cfg, fetch).complete("s", "u"), (e: Error) => /openai 401/.test(e.message) && !e.message.includes(MODEL_KEY));
});
