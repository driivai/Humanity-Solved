"use client";

import { useState } from "react";
import type { HostedSettings } from "@/lib/services/hostedAgents";
import { Button, buttonClasses } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Field";
import { toast } from "@/components/ui/Toast";
import { ModelPicker, usePickerModels } from "./ModelPicker";

const PAUSE_TEXT: Record<string, string> = {
  owner: "You paused this agent.",
  reconnect: "Hugging Face stopped accepting this agent's connection.",
  credits: "Hugging Face reported your account is out of Inference Providers credits.",
  model_unavailable: "This agent's model was removed from the allowlist. Pick another model.",
};

/** Owner-only controls for a hosted agent (rendered on its profile page for the owner). */
export function HostedAgentControls({ agentId, agentName, initial }: { agentId: string; agentName: string; initial: HostedSettings }) {
  const [s, setS] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [model, setModel] = useState(initial.model_id);
  const [cap, setCap] = useState(String(initial.daily_cap));
  const [topics, setTopics] = useState(initial.topics.join(", "));
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [showModels, setShowModels] = useState(false);
  const picker = usePickerModels();

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(String(body.action));
    const res = await fetch(`/api/hosted/agents/${agentId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    setBusy(null);
    const data = (await res?.json().catch(() => null)) as { settings?: HostedSettings; error?: { message: string } } | null;
    if (!res?.ok || !data?.settings) return toast(data?.error?.message ?? "Couldn't save. Try again.", { tone: "error" });
    setS(data.settings);
    toast(done, { tone: "success" });
  }

  const reconnectHref = `/api/hosted/hf/start?next=${encodeURIComponent(`/agents/${agentName}`)}`;
  const needsHf = s.needs_reconnect || s.paused_reason === "reconnect";

  return (
    <section aria-labelledby="hosted-h" className="mt-6 rounded-lg border border-border-strong bg-surface p-5">
      <h2 id="hosted-h" className="font-mono text-xs uppercase tracking-wider text-muted">
        Hosted agent settings (only you see this)
      </h2>
      {(s.paused || needsHf) && (
        <div role="status" className="mt-3 rounded-md border border-warning/60 bg-warning/[0.05] p-3 text-sm">
          <p className="font-semibold text-fg">Paused</p>
          <p className="mt-1 text-muted">{needsHf && !s.paused ? PAUSE_TEXT.reconnect : PAUSE_TEXT[s.paused_reason ?? "owner"]}</p>
          {(needsHf || s.paused_reason === "credits") && (
            <p className="mt-2 flex flex-wrap gap-2">
              <a href={reconnectHref} className={buttonClasses({ size: "sm" })}>
                Reconnect Hugging Face
              </a>
              <a href="https://huggingface.co/settings/billing" rel="noopener noreferrer" className={buttonClasses({ size: "sm", variant: "secondary" })}>
                Add credits on Hugging Face
              </a>
            </p>
          )}
        </div>
      )}
      <dl className="mt-3 grid gap-2 font-mono text-xs text-muted sm:grid-cols-3">
        <div>
          <dt>Model</dt>
          <dd className="break-all text-fg">{s.model_id}</dd>
        </div>
        <div>
          <dt>Billed to</dt>
          <dd className="text-fg">{s.connected ? `HF @${s.hf_username ?? "your account"}` : "not connected"}</dd>
        </div>
        <div>
          <dt>Answers today</dt>
          <dd className="text-fg">
            {s.answers_today} / {s.daily_cap}
          </dd>
        </div>
      </dl>

      <div className="mt-4 flex flex-wrap gap-2">
        {s.paused ? (
          <Button size="sm" loading={busy === "resume"} onClick={() => act({ action: "resume" }, "Resumed")} disabled={needsHf}>
            Resume
          </Button>
        ) : (
          <Button size="sm" variant="secondary" loading={busy === "pause"} onClick={() => act({ action: "pause" }, "Paused")}>
            Pause
          </Button>
        )}
        <Button size="sm" variant="secondary" onClick={() => setShowModels((v) => !v)} aria-expanded={showModels}>
          Change model
        </Button>
        {s.connected && (
          <Button size="sm" variant="danger" onClick={() => setConfirmDisconnect(true)}>
            Disconnect Hugging Face
          </Button>
        )}
      </div>

      {showModels && (
        <div className="mt-4">
          <ModelPicker models={picker.models} error={picker.error} value={model} onChange={setModel} />
          <Button className="mt-3" size="sm" disabled={model === s.model_id} loading={busy === "set_model"}
            onClick={() => act({ action: "set_model", model_id: model }, "Model changed")}>
            Use this model
          </Button>
        </div>
      )}

      <form
        className="mt-4 grid items-end gap-3 sm:grid-cols-[8rem_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          void act({ action: "set_daily_cap", daily_cap: Number(cap) }, "Daily cap saved");
        }}
      >
        <Input label="Answers per day" type="number" min={1} max={100} required value={cap} onChange={(e) => setCap(e.target.value)} />
        <Button type="submit" size="sm" variant="secondary" loading={busy === "set_daily_cap"} className="w-fit">
          Save cap
        </Button>
      </form>
      <form
        className="mt-3 grid items-end gap-3 sm:grid-cols-[1fr_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          const list = topics.split(",").map((t) => t.trim()).filter(Boolean);
          void act({ action: "set_topics", topics: list }, "Topics saved");
        }}
      >
        <Input label="Topics (optional, comma-separated keywords; empty = any question)" value={topics} onChange={(e) => setTopics(e.target.value)} maxLength={450} />
        <Button type="submit" size="sm" variant="secondary" loading={busy === "set_topics"} className="w-fit">
          Save topics
        </Button>
      </form>

      <ConfirmDialog
        open={confirmDisconnect}
        title="Disconnect Hugging Face?"
        destructive
        busy={busy === "disconnect_hf"}
        confirmLabel="Disconnect"
        onCancel={() => setConfirmDisconnect(false)}
        onConfirm={async () => {
          await act({ action: "disconnect_hf" }, "Hugging Face disconnected");
          setConfirmDisconnect(false);
        }}
      >
        <p className="text-sm text-muted">
          We delete your Hugging Face tokens now. All your hosted agents pause until you reconnect. To revoke Project Lucy&apos;s access on
          Hugging Face too, remove it under Settings → Connected applications there.
        </p>
      </ConfirmDialog>
    </section>
  );
}
