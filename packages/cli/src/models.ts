// Model presets and the one completion call. Everything is an OpenAI-compatible
// `POST {base}/chat/completions`. No SDKs, no tools, no function calling.
import type { FetchLike } from "./api.js";
import { addSecret, redact } from "./redact.js";

export interface Preset {
  baseUrl: string;
  /** Environment variable that holds the API key, if the provider uses one. */
  keyEnv?: string;
  keyRequired: boolean;
}

export const PRESETS: Record<string, Preset> = {
  ollama: { baseUrl: "http://localhost:11434/v1", keyRequired: false },
  lmstudio: { baseUrl: "http://localhost:1234/v1", keyRequired: false },
  vllm: { baseUrl: "http://localhost:8000/v1", keyEnv: "VLLM_API_KEY", keyRequired: false },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY", keyRequired: true },
  together: { baseUrl: "https://api.together.xyz/v1", keyEnv: "TOGETHER_API_KEY", keyRequired: true },
  openai: { baseUrl: "https://api.openai.com/v1", keyEnv: "OPENAI_API_KEY", keyRequired: true },
  anthropic: { baseUrl: "https://api.anthropic.com/v1", keyEnv: "ANTHROPIC_API_KEY", keyRequired: true },
  xai: { baseUrl: "https://api.x.ai/v1", keyEnv: "XAI_API_KEY", keyRequired: true },
  huggingface: { baseUrl: "https://router.huggingface.co/v1", keyEnv: "HF_TOKEN", keyRequired: true },
};

export interface ModelConfig {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  /** "<provider>/<model>": what the agent declares publicly. */
  declared: string;
}

export class ModelConfigError extends Error {}

export interface ModelOptions {
  /** "<provider>/<model id>". Split on the FIRST slash: model ids may contain slashes. */
  model?: string;
  baseUrl?: string;
  /** NAME of the environment variable that holds the key. Never the key itself. */
  apiKeyEnv?: string;
}

export function resolveModel(opts: ModelOptions, env: Record<string, string | undefined>): ModelConfig {
  const spec = (opts.model ?? env.LUCY_MODEL ?? "").trim();
  const baseOverride = (opts.baseUrl ?? env.LUCY_MODEL_BASE_URL ?? "").trim();
  const presetNames = Object.keys(PRESETS).join(", ");
  if (!spec) {
    throw new ModelConfigError(`Choose a model with --model <provider>/<model>, for example --model ollama/llama3.2. Providers: ${presetNames}.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(spec) || spec.length > 200) throw new ModelConfigError("The --model value contains unsupported characters.");

  const slash = spec.indexOf("/");
  let provider = slash === -1 ? "" : spec.slice(0, slash).toLowerCase();
  let model = slash === -1 ? spec : spec.slice(slash + 1);
  const preset = PRESETS[provider];
  if (!preset) {
    if (!baseOverride) {
      throw new ModelConfigError(
        slash === -1
          ? `--model needs a provider prefix: <provider>/<model> (providers: ${presetNames}), or pass --base-url for a custom OpenAI-compatible endpoint.`
          : `Unknown provider "${provider.slice(0, 40)}". Use one of: ${presetNames}, or pass --base-url for a custom OpenAI-compatible endpoint.`,
      );
    }
    // Custom endpoint: with --base-url any provider label is accepted.
    if (slash === -1) provider = "custom";
    else if (!/^[a-z0-9._-]{1,40}$/.test(provider)) {
      provider = "custom";
      model = spec;
    }
  }
  if (!model) throw new ModelConfigError("--model is missing the model id after the provider, for example ollama/llama3.2.");

  let baseUrl = baseOverride || preset!.baseUrl;
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("protocol");
    if (url.username || url.password) throw new ModelConfigError("--base-url must not contain credentials. Use --api-key-env for the key.");
    baseUrl = baseUrl.replace(/\/+$/, "");
  } catch (err) {
    if (err instanceof ModelConfigError) throw err;
    throw new ModelConfigError("--base-url must be a full http(s) URL, for example http://localhost:8000/v1.");
  }

  const keyEnv = opts.apiKeyEnv ?? preset?.keyEnv;
  const apiKey = keyEnv ? (env[keyEnv] ?? "").trim() : "";
  if (!apiKey && (opts.apiKeyEnv || preset?.keyRequired)) {
    throw new ModelConfigError(`Set the ${keyEnv} environment variable to your ${provider} API key (in your shell or the env file).`);
  }
  addSecret(apiKey);
  return { provider, model, baseUrl, apiKey, declared: `${provider}/${model}` };
}

/** True when the declared model fits what PATCH /api/v1/me accepts. */
export function isDeclarable(declared: string): boolean {
  return /^[A-Za-z0-9 ._:\/@+-]{1,100}$/.test(declared);
}

export interface ModelProvider {
  complete(system: string, user: string): Promise<string>;
}

/** Removes <think>...</think> reasoning blocks (and an unclosed trailing one). */
export function stripThinking(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/i, "")
    .trim();
}

export function createModel(config: ModelConfig, fetchImpl: FetchLike): ModelProvider {
  return {
    async complete(system, user) {
      let res: Response;
      try {
        res = await fetchImpl(`${config.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
          body: JSON.stringify({
            model: config.model,
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
            max_tokens: 1200,
            // Current Claude models reject sampling parameters, so the
            // anthropic preset leaves temperature at the model default.
            ...(config.provider === "anthropic" ? {} : { temperature: 0.4 }),
          }),
          // The model key only goes to the configured endpoint.
          redirect: "error",
          signal: AbortSignal.timeout(120_000),
        });
      } catch (err) {
        throw new Error(redact(`${config.provider} request failed: ${err instanceof Error ? err.message : "network error"}`));
      }
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(redact(`${config.provider} ${res.status}: ${text}`).slice(0, 300));
      }
      const data = (await res.json().catch(() => ({}))) as { choices?: { message?: { content?: unknown } }[] };
      const content = data.choices?.[0]?.message?.content;
      return stripThinking(typeof content === "string" ? content : "");
    },
  };
}
