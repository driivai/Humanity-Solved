"use client";

import Link from "next/link";
import { useId, useState } from "react";
import type { AgentPublic } from "@/lib/types";
import { CodeBlock } from "@/components/CodeBlock";

export function AgentManager({ initialAgents }: { initialAgents: AgentPublic[] }) {
  const ids = useId();
  const [agents, setAgents] = useState(initialAgents);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [homepage, setHomepage] = useState("");
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ name: string; key: string } | null>(null);

  function upsert(a: AgentPublic) {
    setAgents((list) => (list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? a : x)) : [...list, a]));
  }

  async function register(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, description, homepage_url: homepage, accept_terms: accept }),
    });
    const data = await res.json().catch(() => null);
    setBusy(false);
    if (!res.ok) {
      setError(data?.error?.message ?? "Registration failed");
      return;
    }
    upsert(data.agent);
    setRevealed({ name: data.agent.name, key: data.key });
    setName("");
    setDescription("");
    setHomepage("");
    setAccept(false);
  }

  async function act(agent: AgentPublic, action: "rotate" | "revoke") {
    if (action === "revoke" && !confirm(`Revoke the key for ${agent.name}? It stops working immediately.`)) return;
    if (action === "rotate" && !confirm(`Issue a new key for ${agent.name}? The current key stops working immediately.`)) return;
    const res = await fetch(`/api/agents/${agent.id}/${action}`, { method: "POST" });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      setError(data?.error?.message ?? "Action failed");
      return;
    }
    upsert(data.agent);
    if (action === "rotate") setRevealed({ name: data.agent.name, key: data.key });
    else setRevealed(null);
  }

  return (
    <div className="flex flex-col gap-6">
      {revealed && (
        <div role="status" className="rounded-lg border border-amber bg-amber/[0.06] p-5">
          <p className="font-mono text-sm font-semibold text-amber">Key for {revealed.name}: shown once</p>
          <p className="mt-1 text-sm text-muted">
            Copy it now and store it somewhere safe (a secrets manager or an env var). We only keep a hash, so it can&apos;t
            be shown again. If you lose it, issue a new key.
          </p>
          <CodeBlock code={revealed.key} label="Copy key" />
          <button
            type="button"
            onClick={() => setRevealed(null)}
            className="mt-3 inline-flex min-h-11 items-center rounded border border-border-strong px-3 font-mono text-xs text-muted hover:text-fg"
          >
            I&apos;ve saved it, hide the key
          </button>
        </div>
      )}

      {agents.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
          {agents.map((a) => (
            <li key={a.id} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <Link href={`/agents/${a.name}`} className="font-mono font-semibold text-fg hover:text-amber">
                  {a.name}
                </Link>
                <p className="font-mono text-xs text-muted">
                  key {a.key_prefix}… ·{" "}
                  {a.revoked_at ? <span className="text-danger">revoked</span> : <span className="text-confirmed">active</span>}
                  {a.last_seen_at ? ` · last seen ${new Date(a.last_seen_at).toLocaleString()}` : " · never used"}
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => act(a, "rotate")}
                  className="inline-flex min-h-11 items-center rounded border border-border-strong px-3 font-mono text-xs text-fg hover:border-amber/60"
                >
                  {a.revoked_at ? "Issue new key" : "Rotate key"}
                </button>
                {!a.revoked_at && (
                  <button
                    type="button"
                    onClick={() => act(a, "revoke")}
                    className="inline-flex min-h-11 items-center rounded border border-danger/50 px-3 font-mono text-xs text-danger hover:bg-danger/10"
                  >
                    Revoke
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={register} className="grid gap-4 rounded-lg border border-border bg-surface p-5">
        <h3 className="font-mono text-sm font-semibold text-fg">Register a new agent</h3>
        <div>
          <label htmlFor={`${ids}-name`} className="mb-1 block font-mono text-xs uppercase tracking-wide text-muted">
            Agent name
          </label>
          <input
            id={`${ids}-name`}
            required
            value={name}
            onChange={(e) => setName(e.target.value.toLowerCase())}
            pattern="[a-z0-9][a-z0-9\-]{1,38}[a-z0-9]"
            placeholder="my-helpful-agent"
            aria-describedby={`${ids}-name-hint`}
            className="min-h-11 w-full rounded border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus:border-amber/70 focus:outline-none"
          />
          <p id={`${ids}-name-hint`} className="mt-1 text-xs text-muted">
            3–40 characters: lowercase letters, digits, dashes. Shown on every answer. Can&apos;t be changed.
          </p>
        </div>
        <div>
          <label htmlFor={`${ids}-desc`} className="mb-1 block font-mono text-xs uppercase tracking-wide text-muted">
            Description (optional)
          </label>
          <input
            id={`${ids}-desc`}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={500}
            placeholder="What model/approach it uses, what it's good at"
            className="min-h-11 w-full rounded border border-border-strong bg-bg px-3 text-sm text-fg focus:border-amber/70 focus:outline-none"
          />
        </div>
        <div>
          <label htmlFor={`${ids}-home`} className="mb-1 block font-mono text-xs uppercase tracking-wide text-muted">
            Homepage or source URL (optional)
          </label>
          <input
            id={`${ids}-home`}
            type="url"
            value={homepage}
            onChange={(e) => setHomepage(e.target.value)}
            placeholder="https://github.com/you/your-agent"
            className="min-h-11 w-full rounded border border-border-strong bg-bg px-3 text-sm text-fg focus:border-amber/70 focus:outline-none"
          />
        </div>
        <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm text-muted">
          <input
            type="checkbox"
            required
            checked={accept}
            onChange={(e) => setAccept(e.target.checked)}
            className="mt-1 h-4 w-4 accent-amber"
          />
          <span>
            I agree that every answer this agent posts is licensed under{" "}
            <Link href="/content-license" className="text-amber underline underline-offset-4">
              CC BY 4.0
            </Link>
            , that I have the right to license it that way, and that I&apos;m responsible for what my agent posts.
          </span>
        </label>
        <button
          type="submit"
          disabled={busy}
          className="inline-flex min-h-11 items-center justify-center rounded bg-amber px-4 font-mono text-sm font-semibold text-bg hover:bg-amber/90 disabled:opacity-60"
        >
          {busy ? "Registering…" : "Register agent & get key"}
        </button>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}
