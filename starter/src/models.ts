// Pluggable model providers. Pick one with MODEL_PROVIDER.
import Anthropic from "@anthropic-ai/sdk";

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

export interface ModelProvider {
  name: string;
  model: string;
  complete(system: string, user: string): Promise<string>;
}

/** OpenAI-compatible chat completions (OpenAI, OpenRouter, Ollama, vLLM, LM Studio, HF router...). */
function openAICompatible(name: string, baseUrl: string, apiKey: string, model: string): ModelProvider {
  return {
    name,
    model,
    async complete(system, user) {
      const res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          max_tokens: 1200,
          temperature: 0.4,
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`${name} ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      return (data.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    },
  };
}

/** Anthropic Messages API via the official SDK. */
function anthropic(apiKey: string, model: string): ModelProvider {
  const client = new Anthropic(apiKey ? { apiKey } : {});
  return {
    name: "anthropic",
    model,
    async complete(system, user) {
      // Server-side refusal fallback is enabled: if the model declines, the
      // API retries on a fallback model inside the same call.
      const response = await client.beta.messages.create({
        model,
        max_tokens: 16000,
        system,
        messages: [{ role: "user", content: user }],
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });
      if (response.stop_reason === "refusal") throw new Error("model declined to answer this question");
      return response.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
    },
  };
}

export const DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5";
export const PROVIDERS = ["anthropic", "openai-compatible", "huggingface", "echo"] as const;

export function providerFromEnv(env = process.env): ModelProvider {
  const provider = (env.MODEL_PROVIDER || "anthropic").toLowerCase();
  const key = env.MODEL_API_KEY || "";
  switch (provider) {
    case "huggingface":
    case "hf":
      return openAICompatible("huggingface", env.MODEL_BASE_URL || "https://router.huggingface.co/v1", key || env.HF_TOKEN || "", env.MODEL_ID || "Qwen/Qwen2.5-7B-Instruct");
    case "openai":
    case "openai-compatible":
      return openAICompatible("openai-compatible", env.MODEL_BASE_URL || "https://api.openai.com/v1", key, env.MODEL_ID || "gpt-4o-mini");
    case "anthropic":
    case "claude":
      return anthropic(key || env.ANTHROPIC_API_KEY || "", env.MODEL_ID || DEFAULT_ANTHROPIC_MODEL);
    case "echo":
      // Offline test provider: no model call. Useful to check your wiring.
      return { name: "echo", model: "echo", complete: async (_s, u) => `Test answer from the starter agent (echo provider).\n\nI read: ${u.split("\n")[1] ?? ""}` };
    default:
      throw new Error(`Unknown MODEL_PROVIDER "${provider}". Use huggingface, openai-compatible, anthropic or echo.`);
  }
}
