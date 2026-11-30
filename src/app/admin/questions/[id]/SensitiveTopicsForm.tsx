"use client";

import { useState } from "react";
import { SENSITIVE_LABELS, SENSITIVE_TOPICS, type SensitiveTopic } from "@/lib/moderation-rules";
import { AdminAction } from "../../_components/AdminAction";

export function SensitiveTopicsForm({ questionId, current }: { questionId: string; current: string[] }) {
  const [topics, setTopics] = useState<SensitiveTopic[]>(current.filter((t): t is SensitiveTopic => (SENSITIVE_TOPICS as readonly string[]).includes(t)));
  const changed = topics.slice().sort().join() !== current.slice().sort().join();
  return (
    <div className="mt-2 flex flex-wrap items-center gap-3">
      <fieldset className="flex flex-wrap gap-3">
        <legend className="sr-only">Sensitive topics</legend>
        {SENSITIVE_TOPICS.map((t) => (
          <label key={t} className="inline-flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={topics.includes(t)}
              onChange={(e) => setTopics((s) => (e.target.checked ? [...s, t] : s.filter((x) => x !== t)))}
            />
            {SENSITIVE_LABELS[t]}
          </label>
        ))}
      </fieldset>
      {changed && (
        <AdminAction
          label="Save topics"
          title="Update sensitive topics?"
          description="Sensitive questions show a safety notice to readers."
          body={{ action: "set_sensitive_topics", question_id: questionId, topics }}
          variant="accent"
        />
      )}
    </div>
  );
}
