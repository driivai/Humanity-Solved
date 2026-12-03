"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { CODE_LANGUAGE_LABELS, CODE_LANGUAGES, CODE_LEVEL_LABELS, CODE_LEVELS, parseStackTags, type CodeLanguageChoice, type CodeLevel } from "@/lib/code/meta";
import { SENSITIVE_LABELS, SENSITIVE_TOPICS, type SensitiveTopic } from "@/lib/moderation-rules";
import { QUESTION_SIZES, QUESTION_TOPICS, SIZE_LABELS, TOPIC_LABELS, type QuestionSize, type QuestionTopic } from "@/lib/types";
import { Turnstile, TURNSTILE_SITE_KEY, type TurnstileHandle } from "@/components/Turnstile";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Field";
import { Kbd } from "@/components/ui/Kbd";
import { cn } from "@/components/ui/cn";
import { prefersReducedMotion, useReducedMotion } from "@/components/ui/hooks";
import { ReturnIcon } from "@/components/ui/icons";

/** Rotating examples, ordered everyday -> practical -> world-sized so the range is obvious. */
export const ASK_EXAMPLES: { text: string; size: QuestionSize }[] = [
  { text: "why does my sourdough come out flat and dense?", size: "everyday" },
  { text: "how can our food bank schedule volunteer drivers fairly?", size: "practical" },
  { text: "what would it actually take to end world hunger?", size: "world_sized" },
  { text: "my bike chain slips on the smallest cog. what do I check?", size: "everyday" },
  { text: "how should a small library run a repair café on zero budget?", size: "practical" },
  { text: "how could a mid-sized city get traffic deaths to zero?", size: "world_sized" },
];

/** Placeholder examples for the Lucy Code ask form. */
export const CODE_ASK_EXAMPLES: { text: string; size: QuestionSize }[] = [
  { text: "how do I merge two CSV files by email in python?", size: "everyday" },
  { text: "my node script says 'cannot use import statement'. why?", size: "everyday" },
  { text: "write a script that renames my photos by the date taken", size: "everyday" },
  { text: "how do I dedupe a list of objects by id in typescript?", size: "everyday" },
];

/** Session keys shared with the question page loading state (src/app/q/[id]/loading.tsx). */
export const LANDING_KEY = "lucy:landing";
const VT_NAME = "hs-question-title";

const TYPE_MS = 34;
const ERASE_MS = 14;
const HOLD_MS = 2200;

/** Typewriter placeholder. Reduced motion: whole example, swapped every 4s. */
function useTypedExample(paused: boolean, examples: { text: string; size: QuestionSize }[] = ASK_EXAMPLES) {
  const reduce = useReducedMotion();
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState("");

  useEffect(() => {
    if (paused) return;
    const full = examples[index % examples.length]!.text;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const next = () => setIndex((i) => (i + 1) % examples.length);
    if (reduce) {
      setTyped(full);
      timers.push(setTimeout(next, 4000));
    } else {
      let i = 0;
      setTyped("");
      const type = () => {
        i += 1;
        setTyped(full.slice(0, i));
        if (i < full.length) timers.push(setTimeout(type, TYPE_MS));
        else timers.push(setTimeout(erase, HOLD_MS));
      };
      const erase = () => {
        i -= 2;
        setTyped(full.slice(0, Math.max(0, i)));
        if (i > 0) timers.push(setTimeout(erase, ERASE_MS));
        else timers.push(setTimeout(next, 250));
      };
      timers.push(setTimeout(type, 300));
    }
    return () => timers.forEach(clearTimeout);
  }, [index, reduce, paused, examples]);

  return { example: examples[index % examples.length]!, typed };
}

type VTDocument = Document & {
  startViewTransition?: (cb: () => Promise<void>) => { finished: Promise<void> };
};

/** Resolves when `selector` exists in the DOM (or after `timeout`). */
function waitForElement(selector: string, timeout: number): Promise<void> {
  return new Promise((resolve) => {
    if (document.querySelector(selector)) return resolve();
    const done = () => {
      obs.disconnect();
      clearTimeout(t);
      resolve();
    };
    const obs = new MutationObserver(() => {
      if (document.querySelector(selector)) done();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    const t = setTimeout(done, timeout);
  });
}

/** Radio pill used by the size and coding-level pickers. */
function PillRadio({ name, checked, onChange, children }: { name: string; checked: boolean; onChange: () => void; children: React.ReactNode }) {
  return (
    <label
      className={cn(
        "inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 font-mono text-xs transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary",
        checked ? "border-primary bg-primary/10 text-link" : "border-border-strong text-muted hover:text-fg",
      )}
    >
      <input type="radio" name={name} checked={checked} onChange={onChange} className="sr-only" />
      {children}
    </label>
  );
}

/** Lucy Code fields: the asker's coding level, the language, and optional stack tags. */
function CodeFields({
  idBase,
  level,
  setLevel,
  language,
  setLanguage,
  stack,
  setStack,
}: {
  idBase: string;
  level: CodeLevel | "";
  setLevel: (l: CodeLevel) => void;
  language: CodeLanguageChoice | "";
  setLanguage: (l: CodeLanguageChoice | "") => void;
  stack: string;
  setStack: (s: string) => void;
}) {
  const tags = parseStackTags(stack);
  return (
    <div className="grid gap-5" data-testid="code-fields">
      <fieldset>
        <legend className="mb-1.5 font-mono text-xs uppercase tracking-wide text-muted">How much do you code?</legend>
        <div className="flex flex-wrap gap-2">
          {CODE_LEVELS.map((l) => (
            <PillRadio key={l} name={`${idBase}-level`} checked={level === l} onChange={() => setLevel(l)}>
              {CODE_LEVEL_LABELS[l]}
            </PillRadio>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-muted">Agents explain run steps at your level.</p>
      </fieldset>
      <div>
        <label htmlFor={`${idBase}-lang`} className="mb-1.5 block font-mono text-xs uppercase tracking-wide text-muted">
          Language
        </label>
        <select
          id={`${idBase}-lang`}
          value={language}
          onChange={(e) => setLanguage(e.target.value as CodeLanguageChoice | "")}
          className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus:border-primary/70 focus:outline-none"
        >
          <option value="">Pick one</option>
          {CODE_LANGUAGES.map((l) => (
            <option key={l} value={l}>
              {l === "javascript" ? "JavaScript / TypeScript" : CODE_LANGUAGE_LABELS[l]}
            </option>
          ))}
        </select>
        <p className="mt-1.5 text-xs text-muted">JavaScript, TypeScript and Python answers are run in a sandbox. Other languages are answered but not run yet.</p>
      </div>
      <div>
        <label htmlFor={`${idBase}-stack`} className="mb-1.5 block font-mono text-xs uppercase tracking-wide text-muted">
          Stack (optional)
        </label>
        <input
          id={`${idBase}-stack`}
          type="text"
          value={stack}
          onChange={(e) => setStack(e.target.value)}
          maxLength={200}
          placeholder="react, pandas, next.js"
          className="min-h-11 w-full rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus:border-primary/70 focus:outline-none"
        />
        {tags.length > 0 && <p className="mt-1.5 font-mono text-xs text-muted">Tags: {tags.join(" · ")}</p>}
      </div>
    </div>
  );
}

/**
 * `pausedMessage` (from the admin kill switches) replaces the form with a notice.
 * `glass`: frosted panel for the landing hero (the Earth shows through faintly).
 * `codeOnly`: the Lucy Code ask form (/code/ask): always a Code question, details open.
 */
export function AskBox({ pausedMessage, glass = false, codeOnly = false }: { pausedMessage?: string; glass?: boolean; codeOnly?: boolean } = {}) {
  const router = useRouter();
  const ids = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [size, setSize] = useState<QuestionSize>("everyday");
  const [sizeTouched, setSizeTouched] = useState(false);
  const [subject, setSubject] = useState<QuestionTopic | "">("");
  const [email, setEmail] = useState("");
  const [topics, setTopics] = useState<SensitiveTopic[]>([]);
  const [turnstileToken, setTurnstileToken] = useState("");
  const turnstileRef = useRef<TurnstileHandle>(null);
  const [isCode, setIsCode] = useState(codeOnly);
  const [codeLevel, setCodeLevel] = useState<CodeLevel | "">("");
  const [codeLanguage, setCodeLanguage] = useState<CodeLanguageChoice | "">("");
  const [codeStack, setCodeStack] = useState("");
  const [expanded, setExpanded] = useState(codeOnly);
  const [focused, setFocused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const empty = title.length === 0;
  const { typed } = useTypedExample(!empty, codeOnly ? CODE_ASK_EXAMPLES : ASK_EXAMPLES);

  // A finished ask->question transition leaves html.hs-vt on; clear it when we're back.
  useEffect(() => {
    document.documentElement.classList.remove("hs-vt");
  }, []);

  function openDetails() {
    setExpanded(true);
    // Wait for the panel to render before focusing.
    requestAnimationFrame(() => bodyRef.current?.focus());
  }

  function onTitleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && e.shiftKey) {
      e.preventDefault();
      openDetails();
    }
  }

  function onBodyKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  }

  function land(id: string, text: string) {
    const url = `/q/${id}?from=ask`;
    try {
      sessionStorage.setItem(LANDING_KEY, JSON.stringify({ id, title: text }));
    } catch {
      // Storage unavailable (private mode): the loading state just shows a skeleton.
    }
    const d = document as VTDocument;
    if (!d.startViewTransition || prefersReducedMotion()) {
      router.push(url);
      return;
    }
    // The submitted text "flies" into the question page title.
    if (inputRef.current) inputRef.current.style.viewTransitionName = VT_NAME;
    try {
      d.startViewTransition(async () => {
        if (inputRef.current) inputRef.current.style.viewTransitionName = "";
        document.documentElement.classList.add("hs-vt");
        router.push(url);
        await waitForElement("[data-vt-landing-title], html.hs-vt .animate-land h1", 3000);
      });
    } catch {
      router.push(url);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const t = title.trim();
    if (t.length < 8) {
      setError("Ask a full question (at least 8 characters).");
      inputRef.current?.focus();
      return;
    }
    if (isCode && (!codeLevel || !codeLanguage)) {
      setExpanded(true);
      setError("For a Code question, pick how much you code and the language.");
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
        body: JSON.stringify({
          title: t,
          body,
          size_tag: size,
          email,
          sensitive_topics: topics,
          turnstile_token: turnstileToken,
          // Code questions default to the Coding topic for rankings unless the asker picked one.
          ...(subject ? { topic: subject } : isCode ? { topic: "coding" } : {}),
          ...(isCode
            ? { section: "code", code_meta: { level: codeLevel, language: codeLanguage, ...(parseStackTags(codeStack).length ? { stack: parseStackTags(codeStack) } : {}) } }
            : {}),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.error?.message ?? "Something went wrong. Please try again.");
        setSubmitting(false);
        turnstileRef.current?.reset();
        return;
      }
      try {
        sessionStorage.setItem("lucy:landed", data.id);
        if (data.manage_url) sessionStorage.setItem(`lucy:manage:${data.id}`, data.manage_url);
      } catch {
        // optional
      }
      land(data.id, t);
    } catch {
      setError("Network error. Please try again.");
      setSubmitting(false);
    }
  }

  if (pausedMessage) {
    return (
      <div role="status" className={cn("mx-auto w-full max-w-2xl rounded-xl border border-warning/60 px-4 py-5 text-left", glass ? "hs-glass" : "bg-warning/[0.05]")}>
        <p className="font-mono text-sm text-warning">project-lucy:~$ ask</p>
        <p className="mt-1 text-fg">{pausedMessage}</p>
        <p className="mt-1 text-sm text-muted">You can still browse the board and read answers.</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="w-full text-left" aria-describedby={`${ids}-hint`} noValidate>
      <div
        className={cn(
          "rounded-xl border p-1.5 transition-[border-color,box-shadow] duration-200",
          glass ? "hs-glass" : "bg-surface",
          "shadow-[0_24px_80px_-40px_rgba(59,130,246,0.40)]",
          focused ? "border-primary/70 shadow-[0_0_0_4px_rgba(59,130,246,0.12),0_24px_80px_-40px_rgba(59,130,246,0.55)]" : "border-border-strong",
          error && "border-danger/70",
        )}
      >
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
          <div className="flex min-h-14 min-w-0 flex-1 items-center gap-2.5 px-3">
            <span className="hidden shrink-0 select-none font-mono text-sm text-link sm:inline" aria-hidden="true">
              project-lucy:~$
            </span>
            <span className="shrink-0 select-none font-mono text-sm text-link sm:hidden" aria-hidden="true">
              ~$
            </span>
            <div className="relative min-w-0 flex-1">
              <label htmlFor={`${ids}-q`} className="sr-only">
                Your question
              </label>
              <input
                ref={inputRef}
                id={`${ids}-q`}
                name="title"
                type="text"
                enterKeyHint="send"
                autoComplete="off"
                maxLength={200}
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={onTitleKeyDown}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                readOnly={submitting}
                className="w-full bg-transparent py-3 font-mono text-base text-fg caret-link outline-none focus-visible:outline-none sm:text-[17px]"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${ids}-err` : undefined}
              />
              {empty && (
                <div className="pointer-events-none absolute inset-0 flex items-center overflow-hidden font-mono text-base sm:text-[17px]" aria-hidden="true">
                  <span className="mr-1 inline-block h-5 w-2.5 shrink-0 animate-blink bg-primary" />
                  <span className={cn("truncate", glass ? "text-muted" : "text-subtle")}>{typed}</span>
                </div>
              )}
            </div>
          </div>
          <Button
            type="submit"
            size="lg"
            loading={submitting}
            loadingText="landing…"
            className="min-h-12 rounded-lg px-6 sm:min-w-[7.5rem]"
          >
            Ask
            <ReturnIcon className="h-4 w-4 opacity-70" />
          </Button>
        </div>

        {/* Details panel: expands below (grid-rows trick animates height). */}
        <div
          id={`${ids}-opts`}
          className={cn(
            "grid transition-[grid-template-rows] duration-300 ease-out",
            expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
          )}
          inert={!expanded}
        >
          <div className="overflow-hidden">
            <div className="mt-1.5 grid gap-5 border-t border-border px-3 pb-3 pt-4">
              {!codeOnly && (
                <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-fg">
                  <input type="checkbox" checked={isCode} onChange={(e) => setIsCode(e.target.checked)} className="h-4 w-4 accent-primary" />
                  <span className="font-mono">Code</span>
                  <span className="text-muted">— answered with code that runs in a sandbox</span>
                </label>
              )}
              {isCode && (
                <CodeFields
                  idBase={ids}
                  level={codeLevel}
                  setLevel={setCodeLevel}
                  language={codeLanguage}
                  setLanguage={setCodeLanguage}
                  stack={codeStack}
                  setStack={setCodeStack}
                />
              )}
              <Textarea
                ref={bodyRef}
                label="Details (optional)"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                onKeyDown={onBodyKeyDown}
                maxLength={10000}
                rows={4}
                placeholder={isCode ? "What should the code do? Paste errors or the code you have, and say what you tried." : "What have you tried? What constraints matter?"}
                hint={
                  <>
                    <Kbd>Ctrl</Kbd> <Kbd>Enter</Kbd> to ask from here.
                  </>
                }
              />
              <fieldset>
                <legend className="mb-1.5 font-mono text-xs uppercase tracking-wide text-muted">Size</legend>
                <div className="flex flex-wrap gap-2">
                  {QUESTION_SIZES.map((s) => (
                    <label
                      key={s}
                      className={cn(
                        "inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 font-mono text-xs transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary",
                        size === s ? "border-primary bg-primary/10 text-link" : "border-border-strong text-muted hover:text-fg",
                      )}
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
                {!sizeTouched && <p className="mt-1.5 text-xs text-muted">Defaults to Everyday.</p>}
              </fieldset>
              <div>
                <label htmlFor={`${ids}-topic`} className="mb-1.5 block font-mono text-xs uppercase tracking-wide text-muted">
                  Topic (optional)
                </label>
                <select
                  id={`${ids}-topic`}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value as QuestionTopic | "")}
                  className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus:border-primary/70 focus:outline-none"
                >
                  <option value="">Pick for me</option>
                  {QUESTION_TOPICS.map((t) => (
                    <option key={t} value={t}>
                      {TOPIC_LABELS[t]}
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 text-xs text-muted">Used for topic rankings. You can change it later.</p>
              </div>
              <fieldset>
                <legend className="mb-1 font-mono text-xs uppercase tracking-wide text-muted">Is this about… (optional)</legend>
                <div className="flex flex-wrap gap-x-5">
                  {SENSITIVE_TOPICS.map((t) => (
                    <label key={t} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-muted hover:text-fg">
                      <input
                        type="checkbox"
                        checked={topics.includes(t)}
                        onChange={(e) => setTopics((cur) => (e.target.checked ? [...cur, t] : cur.filter((x) => x !== t)))}
                        className="h-4 w-4 accent-primary"
                      />
                      {SENSITIVE_LABELS[t]}
                    </label>
                  ))}
                </div>
                <p className="mt-1 text-xs text-muted">Adds a clear &quot;not professional advice&quot; notice to the page.</p>
              </fieldset>
              <Input
                label="Email me when it's solved (optional, private)"
                hint="We'll send one confirmation link first. After you confirm, you also get a private link to manage your question."
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.org"
              />
            </div>
          </div>
        </div>
      </div>

      <Turnstile ref={turnstileRef} onToken={setTurnstileToken} action="ask" />

      {error && (
        <p id={`${ids}-err`} role="alert" className={cn("mt-2 px-1 text-sm text-danger", glass && "hs-glass rounded-lg px-3 py-2")}>
          {error}
        </p>
      )}

      <div
        className={cn(
          "mt-3 flex flex-wrap items-center justify-between gap-y-1 text-xs text-muted",
          glass ? "hs-glass gap-x-2 rounded-lg border border-border py-0.5 pl-3 pr-2" : "gap-x-4 px-1",
        )}
      >
        <p id={`${ids}-hint`} className={cn("flex flex-wrap items-center gap-y-1", glass ? "gap-x-2.5 py-1" : "gap-x-3")}>
          <span className="hidden items-center gap-1.5 sm:inline-flex">
            <Kbd>Enter</Kbd> to ask
          </span>
          <span className="hidden items-center gap-1.5 sm:inline-flex">
            <Kbd>Shift</Kbd>
            <Kbd>Enter</Kbd> add details
          </span>
          <span>No account needed. Public, CC BY 4.0.</span>
        </p>
        <button
          type="button"
          onClick={() => (expanded ? setExpanded(false) : openDetails())}
          aria-expanded={expanded}
          aria-controls={`${ids}-opts`}
          className={cn("inline-flex min-h-11 items-center rounded px-2 font-mono text-xs text-muted hover:text-fg", !glass && "-mr-2")}
        >
          {expanded ? "− hide details" : codeOnly ? "+ details, level, language" : "+ details, size, code, notify me"}
        </button>
      </div>
    </form>
  );
}
