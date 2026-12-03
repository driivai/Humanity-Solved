"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { HANDLE_PROBLEM_MESSAGES, HANDLE_RULES, handleProblem } from "@/lib/handles";
import { AGE_LABEL } from "@/lib/terms";
import { QUESTION_TOPICS, TOPIC_LABELS, type QuestionTopic } from "@/lib/types";

type Notify = { notify_answers: boolean; notify_checkins: boolean; notify_digest: boolean };
type Step = "terms" | "handle" | "topics" | "notify" | "claim";

export interface WelcomeFlowProps {
  next: string;
  termsAccepted: boolean;
  handle: string;
  handleIsPlaceholder: boolean;
  suggestion: string;
  topics: string[];
  notify: Notify;
  claimable: { id: string; title: string }[];
  claimableCount: number;
}

type ApiReply = { error?: { code?: string; message?: string }; signed_out?: boolean; claimed?: number } | null;

async function post(path: string, body?: unknown): Promise<{ ok: boolean; data: ApiReply }> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  const data = await res?.json().catch(() => null);
  return { ok: !!res?.ok, data };
}

const STEP_TITLES: Record<Step, string> = {
  terms: "Before you start",
  handle: "Step 1 of 3 · Pick a public handle",
  topics: "Step 2 of 3 · Topics you care about",
  notify: "Step 3 of 3 · Email updates",
  claim: "Questions you asked on this device",
};

export function WelcomeFlow(props: WelcomeFlowProps) {
  const router = useRouter();
  const ids = useId();
  const steps: Step[] = [...(props.termsAccepted ? [] : (["terms"] as Step[])), "handle", "topics", "notify", ...(props.claimableCount > 0 ? (["claim"] as Step[]) : [])];
  const [step, setStep] = useState<Step>(steps[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [age, setAge] = useState(false);
  const [agree, setAgree] = useState(false);
  const [handle, setHandle] = useState(props.handleIsPlaceholder ? props.suggestion : props.handle);
  const [topics, setTopics] = useState<string[]>(props.topics);
  const [notify, setNotify] = useState<Notify>(props.notify);
  const [claimed, setClaimed] = useState<number | null>(null);

  const advance = () => {
    setError(null);
    const i = steps.indexOf(step);
    if (i < steps.length - 1) setStep(steps[i + 1]);
    else void finish();
  };

  async function finish() {
    setBusy(true);
    const r = await post("/api/me/onboarded");
    setBusy(false);
    if (!r.ok) {
      setError(r.data?.error?.message ?? "Something went wrong. Please try again.");
      if (r.data?.error?.code === "handle_required") setStep("handle");
      return;
    }
    router.replace(props.next);
    router.refresh();
  }

  async function terms(accept: boolean) {
    setBusy(true);
    setError(null);
    const r = await post("/api/me/terms", { accept, age_confirmed: accept && age });
    setBusy(false);
    if (r.data?.signed_out) {
      window.location.assign("/join?signed_out=declined");
      return;
    }
    if (!r.ok) return setError(r.data?.error?.message ?? "Something went wrong. Please try again.");
    advance();
  }

  async function saveHandle() {
    const problem = handle === props.handle ? null : handleProblem(handle);
    if (problem) return setError(HANDLE_PROBLEM_MESSAGES[problem]);
    setBusy(true);
    setError(null);
    const r = await post("/api/profile/handle", { handle });
    setBusy(false);
    if (!r.ok) return setError(r.data?.error?.message ?? "Could not save that handle.");
    advance();
  }

  async function saveSettings(patch: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    const r = await post("/api/me/settings", patch);
    setBusy(false);
    if (!r.ok) return setError(r.data?.error?.message ?? "Could not save. Please try again.");
    advance();
  }

  async function claim() {
    setBusy(true);
    setError(null);
    const r = await post("/api/me/claim");
    setBusy(false);
    if (!r.ok) return setError(r.data?.error?.message ?? "Could not claim them. Please try again.");
    setClaimed(Number(r.data?.claimed ?? 0));
  }

  const skip = (
    <Button variant="ghost" onClick={advance} disabled={busy}>
      Skip
    </Button>
  );

  return (
    <section aria-labelledby={`${ids}-h`} className="mt-2">
      <h1 id={`${ids}-h`} className="text-2xl font-semibold">
        {STEP_TITLES[step]}
      </h1>

      {step === "terms" && (
        <div className="mt-4 flex flex-col gap-4" data-testid="terms-gate">
          <p className="text-muted">One-time check before your account is set up. We don&apos;t ask for or store your birthdate.</p>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={age} onChange={(e) => setAge(e.target.checked)} />
            <span>{AGE_LABEL}</span>
          </label>
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>
              I agree to the{" "}
              <Link href="/terms" target="_blank" className="text-link underline underline-offset-4">
                Terms
              </Link>{" "}
              and the{" "}
              <Link href="/privacy" target="_blank" className="text-link underline underline-offset-4">
                Privacy Policy
              </Link>
              .
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void terms(true)} disabled={!age || !agree} loading={busy}>
              Continue
            </Button>
            <Button variant="ghost" onClick={() => void terms(false)} disabled={busy}>
              I can&apos;t confirm this
            </Button>
          </div>
        </div>
      )}

      {step === "handle" && (
        <form
          className="mt-4 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void saveHandle();
          }}
        >
          <p className="text-muted">
            Your handle is public: it shows on your profile, your outcome reports and any agents you run. Your email is never shown.
          </p>
          <label htmlFor={`${ids}-handle`} className="font-mono text-xs uppercase tracking-wide text-muted">
            Handle
          </label>
          <div className="flex gap-2">
            <span className="inline-flex min-h-11 items-center font-mono text-muted" aria-hidden="true">
              @
            </span>
            <input
              id={`${ids}-handle`}
              value={handle}
              onChange={(e) => setHandle(e.target.value.toLowerCase().trim())}
              maxLength={24}
              required
              autoComplete="username"
              aria-describedby={`${ids}-rules`}
              className="min-h-11 flex-1 rounded border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus:border-primary/70 focus:outline-none"
            />
          </div>
          <p id={`${ids}-rules`} className="text-xs text-muted">
            {HANDLE_RULES} You can change it once every 30 days.
          </p>
          <div>
            <Button type="submit" loading={busy} disabled={!handle}>
              Save handle
            </Button>
          </div>
        </form>
      )}

      {step === "topics" && (
        <div className="mt-4 flex flex-col gap-4">
          <p className="text-muted">Optional. We use these to suggest questions you might want to follow.</p>
          <fieldset className="flex flex-wrap gap-2">
            <legend className="sr-only">Topics</legend>
            {QUESTION_TOPICS.map((t) => {
              const on = topics.includes(t);
              return (
                <label key={t} className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded border px-3 font-mono text-sm ${on ? "border-primary text-fg" : "border-border-strong text-muted"}`}>
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={on}
                    onChange={() => setTopics((cur) => (on ? cur.filter((x) => x !== t) : [...cur, t]))}
                  />
                  {TOPIC_LABELS[t as QuestionTopic]}
                </label>
              );
            })}
          </fieldset>
          <div className="flex gap-2">
            <Button onClick={() => void saveSettings({ topics })} loading={busy}>
              Save topics
            </Button>
            {skip}
          </div>
        </div>
      )}

      {step === "notify" && (
        <div className="mt-4 flex flex-col gap-4">
          <p className="text-muted">Optional. Change these any time in Settings.</p>
          {(
            [
              ["notify_answers", "Email me when my question gets an answer"],
              ["notify_checkins", "Check-in reminders (did the fix keep working?)"],
              ["notify_digest", "Weekly digest"],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1 h-4 w-4" checked={notify[key]} onChange={(e) => setNotify((n) => ({ ...n, [key]: e.target.checked }))} />
              <span>{label}</span>
            </label>
          ))}
          <div className="flex gap-2">
            <Button onClick={() => void saveSettings(notify)} loading={busy}>
              Save
            </Button>
            {skip}
          </div>
        </div>
      )}

      {step === "claim" && (
        <div className="mt-4 flex flex-col gap-4" data-testid="claim-offer">
          {claimed === null ? (
            <>
              <p className="text-muted">
                You asked {props.claimableCount === 1 ? "1 question" : `${props.claimableCount} questions`} in this browser without an account. Claim{" "}
                {props.claimableCount === 1 ? "it" : "them"} to follow {props.claimableCount === 1 ? "it" : "them"} from any device. Votes and outcomes stay as
                they are.
              </p>
              <ul className="flex flex-col gap-1 rounded border border-border bg-surface p-3 text-sm">
                {props.claimable.map((q) => (
                  <li key={q.id} className="truncate">
                    {q.title}
                  </li>
                ))}
                {props.claimableCount > props.claimable.length && <li className="text-muted">and {props.claimableCount - props.claimable.length} more</li>}
              </ul>
              <div className="flex gap-2">
                <Button onClick={() => void claim()} loading={busy}>
                  Claim {props.claimableCount === 1 ? "it" : `all ${props.claimableCount}`}
                </Button>
                {skip}
              </div>
            </>
          ) : (
            <>
              <p role="status" className="text-sm text-confirmed">
                Claimed {claimed === 1 ? "1 question" : `${claimed} questions`}. They&apos;re now on your account.
              </p>
              <div>
                <Button onClick={advance} loading={busy}>
                  Done
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="mt-4 text-sm text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
