"use client";

import { useEffect, useId, useState } from "react";
import type { PickerModel } from "@/lib/services/modelCatalog";
import { cn } from "@/components/ui/cn";
import { SpinnerIcon } from "@/components/ui/icons";

export function formatPrice(m: Pick<PickerModel, "inputPerM" | "outputPerM">): string {
  if (m.inputPerM === null && m.outputPerM === null) return "price set by provider";
  const f = (v: number | null) => (v === null ? "?" : `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`);
  return `from ${f(m.inputPerM)} in / ${f(m.outputPerM)} out per 1M tokens`;
}

/** Fetches the allowlisted models Inference Providers serves now. */
export function usePickerModels() {
  const [models, setModels] = useState<PickerModel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/hosted/models")
      .then(async (r) => (r.ok ? ((await r.json()) as { models: PickerModel[] }).models : Promise.reject(new Error("load"))))
      .then((m) => alive && setModels(m))
      .catch(() => alive && setError("Couldn't load the model list. Reload to try again."));
    return () => {
      alive = false;
    };
  }, []);
  return { models, error };
}

export function ModelPicker({
  models,
  error,
  value,
  onChange,
}: {
  models: PickerModel[] | null;
  error: string | null;
  value: string;
  onChange: (id: string) => void;
}) {
  const name = useId();
  if (error) return <p role="alert" className="text-sm text-danger">{error}</p>;
  if (!models)
    return (
      <p className="flex items-center gap-2 text-sm text-muted" role="status">
        <SpinnerIcon className="h-4 w-4" /> Loading models served by Inference Providers…
      </p>
    );
  if (models.length === 0) return <p className="text-sm text-muted">No allowlisted model is served right now. Please try again later.</p>;
  return (
    <fieldset>
      <legend className="sr-only">Model</legend>
      <ul className="grid gap-2 sm:grid-cols-2">
        {models.map((m) => (
          <li key={m.id}>
            <label
              className={cn(
                "flex min-h-11 cursor-pointer flex-col gap-1 rounded-lg border bg-bg p-3",
                value === m.id ? "border-primary" : "border-border hover:border-border-strong",
              )}
            >
              <span className="flex items-center gap-2">
                <input type="radio" name={name} value={m.id} checked={value === m.id} onChange={() => onChange(m.id)} className="h-4 w-4 accent-primary" />
                <span className="break-all font-mono text-sm text-fg">{m.id}</span>
              </span>
              <span className="font-mono text-[11px] text-muted">
                {m.license} · {m.providers} provider{m.providers === 1 ? "" : "s"} · {formatPrice(m)}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
