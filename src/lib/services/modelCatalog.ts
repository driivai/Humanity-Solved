import "server-only";
import { serverEnv } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";

// Which chat models Inference Providers serves right now (GET router.huggingface.co/v1/models,
// cached for an hour), intersected with our license allowlist (model_allowlist). Prices are the
// router's per-provider `pricing.input` / `pricing.output` in USD per 1M tokens.

export interface ProviderOffer {
  provider: string;
  inputPerM: number | null;
  outputPerM: number | null;
  contextLength: number | null;
}

export interface ServedModel {
  id: string;
  providers: ProviderOffer[];
}

export interface AllowlistEntry {
  model_id: string;
  license: string;
  notes: string;
  updated_at: string;
}

export interface PickerModel {
  id: string;
  license: string;
  notes: string;
  providers: number;
  /** Cheapest live provider, USD per 1M tokens (null when the router doesn't say). */
  inputPerM: number | null;
  outputPerM: number | null;
}

const TTL_MS = 3600_000;
let cache: { at: number; models: ServedModel[] } | null = null;

export function clearModelCatalogCache() {
  cache = null;
}

const price = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** Parses the router's /v1/models payload, keeping live providers of text-output models. */
export function parseServedModels(payload: unknown): ServedModel[] {
  const data = (payload as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  const out: ServedModel[] = [];
  for (const m of data as Record<string, unknown>[]) {
    if (typeof m?.id !== "string") continue;
    const outputs = (m.architecture as { output_modalities?: unknown } | undefined)?.output_modalities;
    if (Array.isArray(outputs) && !outputs.includes("text")) continue;
    const providers = (Array.isArray(m.providers) ? (m.providers as Record<string, unknown>[]) : [])
      .filter((p) => typeof p?.provider === "string" && (p.status === undefined || p.status === "live"))
      .map((p) => ({
        provider: p.provider as string,
        inputPerM: price((p.pricing as Record<string, unknown> | undefined)?.input),
        outputPerM: price((p.pricing as Record<string, unknown> | undefined)?.output),
        contextLength: typeof p.context_length === "number" ? p.context_length : null,
      }));
    if (providers.length) out.push({ id: m.id, providers });
  }
  return out;
}

export async function fetchServedModels(fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<ServedModel[]> {
  if (cache && now - cache.at < TTL_MS) return cache.models;
  try {
    const res = await fetchImpl(serverEnv.hosted.modelsUrl, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return cache?.models ?? [];
    const models = parseServedModels(await res.json());
    if (models.length) cache = { at: now, models };
    return models.length ? models : (cache?.models ?? []);
  } catch {
    return cache?.models ?? []; // keep serving the last good list
  }
}

export async function listAllowlist(): Promise<AllowlistEntry[]> {
  const { data, error } = await adminClient().from("model_allowlist").select("model_id, license, notes, updated_at").order("model_id");
  if (error) throw new Error(error.message);
  return (data ?? []) as AllowlistEntry[];
}

export async function isModelAllowlisted(modelId: string): Promise<boolean> {
  const { data } = await adminClient().from("model_allowlist").select("model_id").eq("model_id", modelId).maybeSingle();
  return !!data;
}

function minOf(values: (number | null)[]): number | null {
  const nums = values.filter((v): v is number => v !== null);
  return nums.length ? Math.min(...nums) : null;
}

/** Allowlisted models currently served by Inference Providers, for the model picker. */
export function intersectPicker(allow: AllowlistEntry[], served: ServedModel[]): PickerModel[] {
  const byId = new Map(served.map((m) => [m.id.toLowerCase(), m]));
  return allow
    .map((a) => {
      const m = byId.get(a.model_id.toLowerCase());
      if (!m) return null;
      return {
        id: a.model_id,
        license: a.license,
        notes: a.notes,
        providers: m.providers.length,
        inputPerM: minOf(m.providers.map((p) => p.inputPerM)),
        outputPerM: minOf(m.providers.map((p) => p.outputPerM)),
      };
    })
    .filter((m): m is PickerModel => m !== null);
}

export async function pickerModels(fetchImpl: typeof fetch = fetch): Promise<PickerModel[]> {
  const [allow, served] = await Promise.all([listAllowlist(), fetchServedModels(fetchImpl)]);
  return intersectPicker(allow, served);
}

// --- Cost estimates (league budget) ---------------------------------------------------------

/** Used when the router doesn't publish a price: deliberately on the expensive side. */
export const FALLBACK_PRICE_PER_M = { input: 3, output: 15 } as const;

/**
 * Worst-case price for a model: the router picks the provider, so budget for the most
 * expensive live one. Unknown prices fall back to FALLBACK_PRICE_PER_M.
 */
export function worstCasePrice(model: ServedModel | undefined): { input: number; output: number } {
  const ins = (model?.providers ?? []).map((p) => p.inputPerM).filter((v): v is number => v !== null);
  const outs = (model?.providers ?? []).map((p) => p.outputPerM).filter((v): v is number => v !== null);
  return {
    input: ins.length ? Math.max(...ins) : FALLBACK_PRICE_PER_M.input,
    output: outs.length ? Math.max(...outs) : FALLBACK_PRICE_PER_M.output,
  };
}

export function costUsd(p: { input: number; output: number }, promptTokens: number, completionTokens: number): number {
  return Math.round(((promptTokens * p.input + completionTokens * p.output) / 1_000_000) * 1e6) / 1e6;
}

/** Pre-call estimate: prompt length ~ chars/3 plus overhead, completion at the max-tokens bound. */
export function estimateCallCost(p: { input: number; output: number }, promptChars: number, maxTokens: number): number {
  return costUsd(p, Math.ceil(promptChars / 3) + 200, maxTokens);
}

/**
 * Glass-box values for an answer Project Lucy produced itself (hosted agents, the league): the
 * cost of the tokens the provider reported, at the model's worst-case live price, and the
 * wall-clock time of the call. No usage reported means no cost (never a guess).
 */
export function measuredGlass(
  price: { input: number; output: number },
  usage: { promptTokens: number; completionTokens: number } | null,
  latencyMs: number,
): { declared_cost_usd: number | null; declared_latency_ms: number } {
  const cost = usage ? costUsd(price, Math.max(0, usage.promptTokens), Math.max(0, usage.completionTokens)) : null;
  return {
    declared_cost_usd: cost == null ? null : Math.min(100, Math.max(0, cost)),
    declared_latency_ms: Math.min(3_600_000, Math.max(0, Math.round(latencyMs))),
  };
}
