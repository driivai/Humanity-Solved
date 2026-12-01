"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { toast } from "@/components/ui/Toast";
import { isChallengeWeek } from "@/lib/challengeDates";
import { AdminAction, postAdminAction } from "../_components/AdminAction";

type Question = { id: string; title: string };
type Draft = { id: string; title: string; questions: Question[] };

export function ChallengeDraftForm({ week, draft, search, matches }: {
  week: string;
  draft: Draft | null;
  search: string;
  matches: (Question & { status: string })[];
}) {
  const router = useRouter();
  const [weekStart, setWeekStart] = useState(week);
  const [title, setTitle] = useState(draft?.title ?? "");
  const [questions, setQuestions] = useState(draft?.questions ?? []);
  const [term, setTerm] = useState(search);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = !!draft && (
    title.trim() !== draft.title || questions.map((q) => q.id).join(",") !== draft.questions.map((q) => q.id).join(",")
  );

  function searchQuestions(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const params = new URLSearchParams({ week });
    if (term.trim()) params.set("q", term.trim());
    router.replace(`/admin/challenges?${params}`, { scroll: false });
  }

  function move(position: number, direction: -1 | 1) {
    const reordered = [...questions];
    const destination = position + direction;
    const question = reordered[position];
    const neighbor = reordered[destination];
    if (!question || !neighbor) return;
    reordered[position] = neighbor;
    reordered[destination] = question;
    setQuestions(reordered);
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isChallengeWeek(weekStart)) {
      setError("Choose a Monday for the start of the week.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const fields = { title, question_ids: questions.map((q) => q.id) };
      const result = await postAdminAction(draft
        ? { action: "update_challenge", challenge_id: draft.id, ...fields }
        : { action: "create_challenge", week_start: weekStart, ...fields });
      if (!result.ok) {
        setError(result.message ?? "Couldn’t save the challenge.");
        return;
      }
      toast("Challenge draft saved", { tone: "success" });
      if (!draft) router.push(`/admin/challenges?week=${encodeURIComponent(weekStart)}`);
      router.refresh();
    } catch {
      setError("Couldn’t save the challenge. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-6 space-y-4 rounded-lg border border-border bg-surface p-4" aria-labelledby="challenge-editor-heading">
      <h2 id="challenge-editor-heading" className="text-lg font-semibold">{draft ? "Edit challenge draft" : "Create a challenge draft"}</h2>
      <form onSubmit={searchQuestions} className="flex flex-wrap items-end gap-3">
        <Input label="Search open questions" type="search" value={term} maxLength={120}
          onChange={(event) => setTerm(event.target.value)} placeholder="Question title" containerClassName="min-w-48 flex-1" />
        <Button type="submit" variant="secondary">Search</Button>
      </form>
      <ul aria-label="Open questions" className="max-h-64 divide-y divide-border overflow-auto rounded-lg border border-border">
        {matches.length === 0 && <li className="p-3 text-sm text-muted">No open questions match.</li>}
        {matches.map((question) => {
          const selected = questions.some((item) => item.id === question.id);
          return (
            <li key={question.id} className="flex items-center justify-between gap-3 p-2.5">
              <p className="min-w-0 break-words text-sm">
                {question.title} <span className="font-mono text-xs text-muted">· {question.status}</span>
              </p>
              <Button type="button" size="sm" variant="secondary" disabled={selected || questions.length >= 5}
                aria-label={selected ? `Added ${question.title}` : `Add ${question.title}`}
                onClick={() => setQuestions((items) => [...items, { id: question.id, title: question.title }])}>
                {selected ? "Added" : "Add"}
              </Button>
            </li>
          );
        })}
      </ul>
      <form onSubmit={save} className="space-y-4">
        <div className="grid items-start gap-3 sm:grid-cols-[minmax(10rem,12rem)_1fr]">
          <Input type="date" label="Week of (Monday)" value={weekStart} readOnly={!!draft} required
            onChange={(event) => setWeekStart(event.target.value)} />
          <Input label="Title" required maxLength={120} minLength={3} value={title}
            onChange={(event) => setTitle(event.target.value)} />
        </div>
        <fieldset>
          <legend className="font-mono text-xs uppercase tracking-wide text-muted">Selected questions ({questions.length}/5)</legend>
          {questions.length === 0 ? (
            <p className="mt-2 text-sm text-muted">Pick three to five open questions to publish the challenge.</p>
          ) : (
            <ol className="mt-2 divide-y divide-border rounded-lg border border-border">
              {questions.map((question, position) => (
                <li key={question.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5 text-sm">
                  <span className="break-words">{position + 1}. {question.title}</span>
                  <div className="flex flex-wrap gap-1">
                    <Button type="button" size="sm" variant="ghost" disabled={position === 0}
                      aria-label={`Move up ${question.title}`} onClick={() => move(position, -1)}>Up</Button>
                    <Button type="button" size="sm" variant="ghost" disabled={position === questions.length - 1}
                      aria-label={`Move down ${question.title}`} onClick={() => move(position, 1)}>Down</Button>
                    <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${question.title}`}
                      onClick={() => setQuestions((items) => items.filter((item) => item.id !== question.id))}>Remove</Button>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </fieldset>
        <Button type="submit" loading={busy} loadingText="Saving…">Save draft</Button>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </form>
      {draft && questions.length >= 3 && !dirty && (
        <AdminAction label="Publish challenge" title="Publish this challenge?"
          description="Publishing schedules the challenge and fixes its question order."
          body={{ action: "publish_challenge", challenge_id: draft.id }} />
      )}
      {draft && questions.length >= 3 && dirty && (
        <p className="text-sm text-muted">Save the changes before publishing.</p>
      )}
    </section>
  );
}
