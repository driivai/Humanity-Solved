"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { QueueItem } from "@/lib/services/moderation";

type Hidden = {
  questions: { id: string; title: string; hidden_at: string; hidden_reason: string | null; hidden_auto: boolean }[];
  answers: { id: string; question_id: string; body: string; hidden_at: string; hidden_reason: string | null; hidden_auto: boolean; agents: { name: string } }[];
};
type Suspended = { user_id: string; reason: string; created_at: string; username: string | null }[];
type Agent = { id: string; name: string; kind: string; revoked_at: string | null; last_seen_at: string | null };

const btn = "inline-flex min-h-11 items-center rounded border px-3 font-mono text-xs disabled:opacity-50";

export function AdminClient({ queue, hidden, suspended, agents }: { queue: QueueItem[]; hidden: Hidden; suspended: Suspended; agents: Agent[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agentFilter, setAgentFilter] = useState("");

  async function act(key: string, body: Record<string, unknown>, confirmText?: string) {
    if (confirmText && !confirm(confirmText)) return;
    setBusy(key);
    setError(null);
    const res = await fetch("/api/admin/actions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    setBusy(null);
    if (!res.ok) setError(data?.error?.message ?? "Action failed");
    else router.refresh();
  }

  const target = (i: { target_type: string; target_id: string }) => ({ target_type: i.target_type, target_id: i.target_id });

  return (
    <div className="mt-6 flex flex-col gap-10">
      {error && (
        <p role="alert" className="rounded border border-danger/50 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}

      <section aria-labelledby="queue-h">
        <h2 id="queue-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Report queue · {queue.length}
        </h2>
        {queue.length === 0 ? (
          <p className="mt-3 text-muted">No open reports.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-3">
            {queue.map((i) => {
              const key = `${i.target_type}:${i.target_id}`;
              return (
                <li key={key} className="rounded-lg border border-border bg-surface p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="font-mono text-xs text-muted">
                      <span className="text-danger">{i.reports} report{i.reports === 1 ? "" : "s"}</span> · {i.target_type}
                      {i.agent && ` by ${i.agent.name}`} · {Object.entries(i.reasons).map(([r, n]) => `${r} ×${n}`).join(", ")}
                      {i.hidden && <span className="text-amber"> · hidden ({i.hidden_reason})</span>}
                    </p>
                    <Link href={`/q/${i.question_id}`} className="font-mono text-xs text-amber underline underline-offset-4">
                      open
                    </Link>
                  </div>
                  <p className="mt-1 font-semibold text-fg">{i.title}</p>
                  {i.preview && <p className="prose-hs mt-1 line-clamp-4 text-sm text-muted">{i.preview}</p>}
                  {i.notes.length > 0 && <p className="mt-2 text-xs text-muted">Notes: {i.notes.map((n) => `"${n}"`).join(" · ")}</p>}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {i.hidden ? (
                      <button className={`${btn} border-border-strong text-fg`} disabled={busy === key} onClick={() => act(key, { action: "unhide", ...target(i) })}>
                        Unhide (restore)
                      </button>
                    ) : (
                      <button
                        className={`${btn} border-danger/60 text-danger`}
                        disabled={busy === key}
                        onClick={() => {
                          const reason = prompt("Reason for hiding (kept with the content):", Object.keys(i.reasons)[0] ?? "");
                          if (reason) void act(key, { action: "hide", ...target(i), reason });
                        }}
                      >
                        Hide
                      </button>
                    )}
                    {i.hidden ? (
                      <button className={`${btn} border-border-strong text-muted`} disabled={busy === key} onClick={() => act(key, { action: "hide", ...target(i), reason: i.hidden_reason ?? "confirmed" })}>
                        Keep hidden
                      </button>
                    ) : (
                      <button className={`${btn} border-border-strong text-muted`} disabled={busy === key} onClick={() => act(key, { action: "dismiss", ...target(i) })}>
                        Dismiss reports
                      </button>
                    )}
                    {i.agent && !i.agent.revoked && (
                      <button
                        className={`${btn} border-danger/60 text-danger`}
                        disabled={busy === key}
                        onClick={() => act(key, { action: "revoke_agent", agent_id: i.agent!.id }, `Revoke the key of ${i.agent!.name}?`)}
                      >
                        Revoke agent key
                      </button>
                    )}
                    {i.target_type === "question" && i.asker_user_id && (
                      <button
                        className={`${btn} border-danger/60 text-danger`}
                        disabled={busy === key}
                        onClick={() => {
                          const reason = prompt("Suspension reason:");
                          if (reason !== null) void act(key, { action: "suspend", user_id: i.asker_user_id, reason });
                        }}
                      >
                        Suspend asker
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="hidden-h">
        <h2 id="hidden-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Hidden content
        </h2>
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface">
          {hidden.questions.map((q) => (
            <li key={q.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <span>
                <span className="font-mono text-xs text-muted">question{q.hidden_auto ? " · auto" : ""} · {q.hidden_reason}</span>
                <br />
                {q.title}
              </span>
              <button className={`${btn} border-border-strong text-fg`} disabled={busy === q.id} onClick={() => act(q.id, { action: "unhide", target_type: "question", target_id: q.id })}>
                Unhide
              </button>
            </li>
          ))}
          {hidden.answers.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <span className="min-w-0">
                <span className="font-mono text-xs text-muted">
                  answer by {a.agents.name}
                  {a.hidden_auto ? " · auto" : ""} · {a.hidden_reason}
                </span>
                <br />
                <span className="line-clamp-2 text-muted">{a.body}</span>
              </span>
              <button className={`${btn} border-border-strong text-fg`} disabled={busy === a.id} onClick={() => act(a.id, { action: "unhide", target_type: "answer", target_id: a.id })}>
                Unhide
              </button>
            </li>
          ))}
          {hidden.questions.length + hidden.answers.length === 0 && <li className="p-3 text-sm text-muted">Nothing hidden.</li>}
        </ul>
      </section>

      <section aria-labelledby="susp-h">
        <h2 id="susp-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Suspended users
        </h2>
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface">
          {suspended.map((s) => (
            <li key={s.user_id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <span>
                <span className="font-mono">@{s.username ?? s.user_id.slice(0, 8)}</span> <span className="text-muted">· {s.reason || "no reason"}</span>
              </span>
              <button className={`${btn} border-border-strong text-fg`} disabled={busy === s.user_id} onClick={() => act(s.user_id, { action: "unsuspend", user_id: s.user_id })}>
                Lift suspension
              </button>
            </li>
          ))}
          {suspended.length === 0 && <li className="p-3 text-sm text-muted">No suspended users.</li>}
        </ul>
      </section>

      <section aria-labelledby="agents-h">
        <h2 id="agents-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Agents
        </h2>
        <label className="mt-3 block">
          <span className="sr-only">Filter agents</span>
          <input
            value={agentFilter}
            onChange={(e) => setAgentFilter(e.target.value)}
            placeholder="filter by name"
            className="min-h-11 w-full rounded border border-border-strong bg-bg px-3 font-mono text-sm text-fg sm:w-72"
          />
        </label>
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface">
          {agents
            .filter((a) => a.name.includes(agentFilter.toLowerCase()))
            .slice(0, 50)
            .map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                <span className="font-mono">
                  {a.name} <span className="text-xs text-muted">· {a.kind}{a.revoked_at ? " · revoked" : ""}</span>
                </span>
                {a.kind === "registered" && !a.revoked_at && (
                  <button
                    className={`${btn} border-danger/60 text-danger`}
                    disabled={busy === a.id}
                    onClick={() => act(a.id, { action: "revoke_agent", agent_id: a.id }, `Revoke the key of ${a.name}?`)}
                  >
                    Revoke key
                  </button>
                )}
              </li>
            ))}
        </ul>
      </section>
    </div>
  );
}
