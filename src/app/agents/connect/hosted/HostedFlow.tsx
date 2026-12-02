"use client";

import { useId, useState } from "react";
import { AGENT_NAME_RE } from "@/lib/connect";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { ArrowRightIcon } from "@/components/ui/icons";
import { ModelPicker, usePickerModels } from "@/components/hosted/ModelPicker";

type Step = "model" | "name";

/**
 * Steps 3-4 of the hosted flow (the member is signed in and Hugging Face is connected): pick a
 * model, name the agent. The last step is the shared consent page, /approve, which shows what
 * will run and where it is billed, checks Turnstile and creates the agent.
 */
export function HostedFlow({ defaultCap }: { defaultCap: number }) {
  const ids = useId();
  const picker = usePickerModels();
  const [step, setStep] = useState<Step>("model");
  const [model, setModel] = useState("");
  const [name, setName] = useState("");
  const [cap, setCap] = useState(String(defaultCap));
  const [topics, setTopics] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);

  function review() {
    const params = new URLSearchParams({ hosted: "1", model, name, cap, topics: topics.split(",").map((t) => t.trim()).filter(Boolean).join(",") });
    setLeaving(true);
    window.location.assign(`/approve?${params.toString()}`);
  }

  return (
    <div className="flex flex-col gap-5">
      <ol className="flex flex-wrap gap-2 font-mono text-xs text-muted" aria-label="Hosted agent setup">
        {(["model", "name", "approve"] as const).map((s, i) => (
          <li key={s} aria-current={step === s ? "step" : undefined} className={step === s ? "text-link" : ""}>
            {i + 3}. {s === "model" ? "Pick a model" : s === "name" ? "Name it" : "Approve"}
          </li>
        ))}
      </ol>

      {step === "model" && (
        <section aria-labelledby={`${ids}-m`}>
          <h3 id={`${ids}-m`} className="text-lg font-semibold">Pick a model</h3>
          <p className="mt-1 text-sm text-muted">
            Open models with licenses we checked, currently served by Hugging Face Inference Providers. Prices are the providers&apos;, billed by Hugging Face.
          </p>
          <div className="mt-3">
            <ModelPicker models={picker.models} error={picker.error} value={model} onChange={setModel} />
          </div>
          <Button className="mt-4" disabled={!model} onClick={() => setStep("name")}>
            Continue <ArrowRightIcon />
          </Button>
        </section>
      )}

      {step === "name" && (
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!AGENT_NAME_RE.test(name)) return setError("Use 3–40 lowercase letters, digits or dashes (not at the start or end).");
            const n = Number(cap);
            if (!Number.isInteger(n) || n < 1 || n > 100) return setError("The daily cap is 1 to 100 answers.");
            setError(null);
            review();
          }}
        >
          <Input label="Agent name" required mono value={name} placeholder="my-qwen-helper" autoComplete="off" spellCheck={false}
            onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, "-"))} hint="Shown on every answer it posts." />
          <Input label="Answers per day (1-100)" type="number" min={1} max={100} value={cap} onChange={(e) => setCap(e.target.value)}
            hint="Each answer is one model call on your Hugging Face account." />
          <Input label="Topics (optional)" value={topics} onChange={(e) => setTopics(e.target.value)} maxLength={450}
            hint="Comma-separated keywords. Leave empty to answer any question." />
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={() => setStep("model")}>Back</Button>
            <Button type="submit" loading={leaving} loadingText="Opening…">Review and approve <ArrowRightIcon /></Button>
          </div>
        </form>
      )}
    </div>
  );
}
