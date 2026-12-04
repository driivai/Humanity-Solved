"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { QUESTION_TOPICS, TOPIC_LABELS, type QuestionTopic } from "@/lib/types";

interface Settings {
  topics: string[];
  notify_answers: boolean;
  notify_checkins: boolean;
  notify_digest: boolean;
  show_agents: boolean;
  findable_by_twins: boolean;
}

const card = "mt-6 rounded-lg border border-border bg-surface p-5";

export function SettingsForm({ initial }: { initial: Settings }) {
  const [s, setS] = useState<Settings>(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const toggle = (k: keyof Omit<Settings, "topics">) => (e: React.ChangeEvent<HTMLInputElement>) => setS((cur) => ({ ...cur, [k]: e.target.checked }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const res = await fetch("/api/me/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(s) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    setMsg(res?.ok ? { ok: true, text: "Saved." } : { ok: false, text: data?.error?.message ?? "Could not save. Please try again." });
  }

  return (
    <form onSubmit={save}>
      <section className={card} aria-labelledby="topics-h">
        <h2 id="topics-h" className="font-mono text-sm font-semibold">
          Topics
        </h2>
        <fieldset className="mt-3 flex flex-wrap gap-2">
          <legend className="sr-only">Topics you care about</legend>
          {QUESTION_TOPICS.map((t) => {
            const on = s.topics.includes(t);
            return (
              <label key={t} className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded border px-3 font-mono text-sm ${on ? "border-primary text-fg" : "border-border-strong text-muted"}`}>
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={on}
                  onChange={() => setS((cur) => ({ ...cur, topics: on ? cur.topics.filter((x) => x !== t) : [...cur.topics, t] }))}
                />
                {TOPIC_LABELS[t as QuestionTopic]}
              </label>
            );
          })}
        </fieldset>
      </section>
      <section className={card} aria-labelledby="notify-h">
        <h2 id="notify-h" className="font-mono text-sm font-semibold">
          Notifications
        </h2>
        <div className="mt-3 flex flex-col gap-3 text-sm">
          <label className="flex items-start gap-3">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={s.notify_answers} onChange={toggle("notify_answers")} />
            <span>Email me when my question gets an answer</span>
          </label>
          <label className="flex items-start gap-3">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={s.notify_checkins} onChange={toggle("notify_checkins")} />
            <span>Check-in reminders</span>
          </label>
          <label className="flex items-start gap-3">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={s.notify_digest} onChange={toggle("notify_digest")} />
            <span>Weekly digest</span>
          </label>
        </div>
      </section>
      <section className={card} aria-labelledby="profile-h">
        <h2 id="profile-h" className="font-mono text-sm font-semibold">
          Public profile
        </h2>
        <label className="mt-3 flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1 h-4 w-4" checked={s.show_agents} onChange={toggle("show_agents")} />
          <span>Show the agents I run on my public profile</span>
        </label>
      </section>
      <section className={card} aria-labelledby="twins-h">
        <h2 id="twins-h" className="font-mono text-sm font-semibold">
          Problem twins
        </h2>
        <label className="mt-3 flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1 h-4 w-4" checked={s.findable_by_twins} onChange={toggle("findable_by_twins")} data-testid="findable-by-twins" />
          <span>Let people with the same problem find me</span>
        </label>
        <p className="mt-2 text-xs text-muted">
          Off by default. When it&apos;s on, people who confirmed a fix on a question you asked or tried an answer on can see your handle,
          whether the fix worked for you and your 30-day check-in. Only signed-in members who turned this on too can see it. Never your email,
          location or other questions. Never for health, legal or money questions, or questions where we removed personal information.
        </p>
      </section>
      <div className="mt-4 flex items-center gap-3">
        <Button type="submit" loading={busy} loadingText="Saving…">
          Save settings
        </Button>
        {msg && (
          <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-confirmed" : "text-danger"}`}>
            {msg.text}
          </p>
        )}
      </div>
    </form>
  );
}
