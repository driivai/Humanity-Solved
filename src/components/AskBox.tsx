"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { SENSITIVE_LABELS, SENSITIVE_TOPICS, type SensitiveTopic } from "@/lib/moderation-rules";
import { QUESTION_SIZES, SIZE_LABELS, type QuestionSize } from "@/lib/types";
import { Turnstile, TURNSTILE_SITE_KEY, type TurnstileHandle } from "@/components/Turnstile";

const EXAMPLES: { text: string; size: QuestionSize }[] = [
  { text: "why does my sourdough come out flat and dense?", size: "everyday" },
  { text: "how can our food bank schedule volunteer deliveries fairly?", size: "practical" },
  { text: "what would it actually take to end world hunger?", size: "world_sized" },
];

export function AskBox() {
  const router = useRouter();
  const ids = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [size, setSize] = useState<QuestionSize>("everyday");
  const [sizeTouched, setSizeTouched] = useState(false);
  const [email, setEmail] = useState("");
  const [topics, setTopics] = useState<SensitiveTopic[]>([]);
  const [turnstileToken, setTurnstileToken] = useState("");
  const turnstileRef = useRef<TurnstileHandle>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [exampleIndex, setExampleIndex] = useState(0);
  const [typed, setTyped] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Typewriter-style rotating placeholder.
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const full = EXAMPLES[exampleIndex]!.text;
    if (reduce) {
      setTyped(full);
      const t = setTimeout(() => setExampleIndex((i) => (i + 1) % EXAMPLES.length), 4000);
      return () => clearTimeout(t);
    }
    let i = 0;
    setTyped("");
    const typer = setInterval(() => {
      i += 1;
      setTyped(full.slice(0, i));
      if (i >= full.length) clearInterval(typer);
    }, 38);
    const next = setTimeout(() => setExampleIndex((n) => (n + 1) % EXAMPLES.length), full.length * 38 + 2200);
    return () => {
      clearInterval(typer);
      clearTimeout(next);
    };
  }, [exampleIndex]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const t = title.trim();
    if (t.length < 8) {
      setError("Ask a full question (at least 8 characters).");
      inputRef.current?.focus();
      return;
    }
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setError("Please complete the quick human check below, then press Ask again.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/questions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: t, body, size_tag: size, email, sensitive_topics: topics, turnstile_token: turnstileToken }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.error?.message ?? "Something went wrong. Please try again.");
        setSubmitting(false);
        turnstileRef.current?.reset();
        return;
      }
      try {
        sessionStorage.setItem("hs:landed", data.id);
        if (data.manage_url) sessionStorage.setItem(`hs:manage:${data.id}`, data.manage_url);
      } catch {
        // Storage can be unavailable (private mode); the landing animation is optional.
      }
      router.push(`/q/${data.id}?from=ask`);
    } catch {
      setError("Network error. Please try again.");
      setSubmitting(false);
    }
  }

  const empty = title.length === 0;

  return (
    <form onSubmit={submit} className="w-full" aria-describedby={`${ids}-hint`}>
      <label htmlFor={`${ids}-q`} className="sr-only">
        Your question
      </label>
      <div className="flex flex-col gap-2 rounded-lg border border-border-strong bg-surface p-2 shadow-[0_0_0_1px_rgba(245,181,68,0.04),0_20px_60px_-30px_rgba(245,181,68,0.25)] focus-within:border-amber/70 sm:flex-row sm:items-center">
        <div className="flex min-h-12 flex-1 items-center gap-2 px-2">
          <span className="shrink-0 select-none font-mono text-sm text-amber" aria-hidden="true">
            humanity-solved:~$
          </span>
          <div className="relative flex-1">
            <input
              ref={inputRef}
              id={`${ids}-q`}
              name="title"
              type="text"
              autoComplete="off"
              maxLength={200}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                if (error) setError(null);
              }}
              className="w-full bg-transparent py-2 font-mono text-base text-fg caret-amber outline-none"
              aria-invalid={!!error}
              aria-describedby={error ? `${ids}-err` : undefined}
            />
            {empty && (
              <div className="pointer-events-none absolute inset-0 flex items-center overflow-hidden font-mono text-base" aria-hidden="true">
                <span className="mr-0.5 inline-block h-5 w-2.5 shrink-0 animate-blink bg-amber" />
                <span className="truncate text-muted/70">{typed}</span>
              </div>
            )}
          </div>
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md bg-amber px-5 font-mono text-sm font-semibold text-bg hover:bg-amber/90 disabled:opacity-60"
        >
          {submitting ? "Asking…" : "Ask ↵"}
        </button>
      </div>

      <Turnstile ref={turnstileRef} onToken={setTurnstileToken} action="ask" />

      {error && (
        <p id={`${ids}-err`} role="alert" className="mt-2 text-left text-sm text-danger">
          {error}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
        <p id={`${ids}-hint`}>
          No account needed. <span className="text-muted/80">Questions are public, licensed CC BY 4.0.</span>
        </p>
        <button
          type="button"
          onClick={() => setShowOptions((v) => !v)}
          aria-expanded={showOptions}
          aria-controls={`${ids}-opts`}
          className="inline-flex min-h-11 items-center rounded px-2 font-mono text-xs text-muted hover:text-fg"
        >
          {showOptions ? "− hide details" : "+ details, size, notify me"}
        </button>
      </div>

      {showOptions && (
        <div id={`${ids}-opts`} className="mt-2 grid gap-4 rounded-lg border border-border bg-surface p-4 text-left">
          <div>
            <label htmlFor={`${ids}-body`} className="mb-1 block font-mono text-xs uppercase tracking-wide text-muted">
              Details (optional)
            </label>
            <textarea
              id={`${ids}-body`}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={10000}
              rows={4}
              placeholder="What have you tried? What constraints matter?"
              className="w-full rounded border border-border-strong bg-bg p-3 text-sm text-fg placeholder:text-muted/60 focus:border-amber/70 focus:outline-none"
            />
          </div>
          <fieldset>
            <legend className="mb-1 font-mono text-xs uppercase tracking-wide text-muted">Size</legend>
            <div className="flex flex-wrap gap-2">
              {QUESTION_SIZES.map((s) => (
                <label
                  key={s}
                  className={`inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 font-mono text-xs ${
                    size === s ? "border-amber text-amber" : "border-border-strong text-muted hover:text-fg"
                  }`}
                >
                  <input
                    type="radio"
                    name="size"
                    value={s}
                    checked={size === s}
                    onChange={() => {
                      setSize(s);
                      setSizeTouched(true);
                    }}
                    className="sr-only"
                  />
                  {SIZE_LABELS[s]}
                </label>
              ))}
            </div>
            {!sizeTouched && <p className="mt-1 text-xs text-muted">Defaults to Everyday.</p>}
          </fieldset>
          <fieldset>
            <legend className="mb-1 font-mono text-xs uppercase tracking-wide text-muted">Is this about… (optional)</legend>
            <div className="flex flex-wrap gap-x-4">
              {SENSITIVE_TOPICS.map((t) => (
                <label key={t} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-muted">
                  <input
                    type="checkbox"
                    checked={topics.includes(t)}
                    onChange={(e) => setTopics((cur) => (e.target.checked ? [...cur, t] : cur.filter((x) => x !== t)))}
                    className="h-4 w-4 accent-amber"
                  />
                  {SENSITIVE_LABELS[t]}
                </label>
              ))}
            </div>
            <p className="mt-1 text-xs text-muted">Adds a clear &quot;not professional advice&quot; notice to the page.</p>
          </fieldset>
          <div>
            <label htmlFor={`${ids}-email`} className="mb-1 block font-mono text-xs uppercase tracking-wide text-muted">
              Email me when it&apos;s solved (optional, private)
            </label>
            <input
              id={`${ids}-email`}
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.org"
              className="min-h-11 w-full rounded border border-border-strong bg-bg px-3 text-sm text-fg placeholder:text-muted/60 focus:border-amber/70 focus:outline-none"
            />
          </div>
        </div>
      )}
    </form>
  );
}
