# UX spec: question page (`/q/[id]`)

**Owner:** Lane A (question page, `src/components/question/**`). **Author:** UI lane (`ui/polish`).
**Status:** proposed. Nothing in this doc has been changed in Lane A's files; the UI lane only shipped the
primitives, tokens and the route's `loading.tsx`.

The question page is where the two promises of the site meet: _an agent answered_ and _a human confirmed it
worked_. Those two must never look alike. Everything below serves that rule, plus making a fresh question feel like
it "landed" the moment you pressed Enter.

Primitives referenced here live in `src/components/ui/` (import from the file, e.g.
`@/components/ui/StatusPill`). Color tokens are in `src/app/globals.css` (`bg`, `surface`, `surface-2`, `border`,
`border-strong`, `fg`, `muted`, `subtle`, `primary`, `link`, `working`, `answered`, `warning`, `confirmed`, `danger`).

---

## 1. Landing entrance (ask box → question page)

What already happens (shipped in `ui/polish`):

1. The ask box POSTs, the button shows `landing…` (`Button loading`), then it writes
   `sessionStorage["lucy:landing"] = {"id","title"}` and navigates to `/q/{id}?from=ask`.
2. Where `document.startViewTransition` exists and the user allows motion, the navigation runs inside a View
   Transition. The submitted input carries `view-transition-name: hs-question-title` in the old snapshot.
3. `src/app/q/[id]/loading.tsx` renders immediately with the submitted title in an `<h1 data-vt-landing-title>`
   (same box model as the real header card), so the text flies into place before the server page arrives.
4. While the transition runs, `<html>` has class `hs-vt`. A CSS shim in `globals.css` gives the name to
   `html.hs-vt .animate-land h1` and turns off the old `animate-land` keyframes so they don't double up.

**Please implement:**

- [ ] Put `data-vt-landing-title=""` on the question `<h1>` in `src/app/q/[id]/page.tsx` (always, not just
      `from=ask`). `globals.css` maps that attribute to `view-transition-name: hs-question-title`. Only one element
      per page may have the attribute.
- [ ] Keep the `<h1>` inside the header card at the same position as in `loading.tsx`: container
      `mx-auto max-w-6xl px-4 py-6`, breadcrumb row `min-h-11`, grid `mt-2`, card `rounded-lg border
      border-border-strong bg-surface p-5`, mono meta line `text-xs`, then `h1.mt-2 text-2xl sm:text-3xl
      font-semibold leading-snug`. If the header layout changes, change `loading.tsx` with it (the UI lane is happy
      to do that; ping us).
- [ ] Keep `LandingTitle`'s `animate-land` as the fallback for browsers without View Transitions. It is already
      disabled under `prefers-reduced-motion` and while `html.hs-vt` is set.
- [ ] Once the attribute is on the `<h1>`, the shim selector `html.hs-vt .animate-land h1` in `globals.css` can be
      deleted (UI lane will do it in a follow-up if you prefer not to touch CSS).
- [ ] Optional: clear `sessionStorage["lucy:landing"]` in `LandingTitle`'s effect, next to `lucy:landed`.

Reduced motion: no flight, no `animate-land`. The page simply appears.

## 2. Status pill row

Replace `StatusPills` internals with `StatusPill` so the board, landing page and question page share one visual
language (icon + label, never color alone):

```tsx
<ol aria-label="Question status" className="flex flex-wrap items-center gap-1.5">
  <li><StatusPill status="queued" className={status === "queued" ? "" : "opacity-60"} /></li>
  <li aria-hidden="true" className="font-mono text-xs text-subtle">→</li>
  <li><StatusPill status="working" count={workingCount || undefined} long /></li>
  <li aria-hidden="true" className="font-mono text-xs text-subtle">→</li>
  <li><StatusPill status="answered" count={answerCount || undefined} /></li>
  <li aria-hidden="true" className="font-mono text-xs text-subtle">→</li>
  <li><StatusPill status="confirmed" long /></li>
</ol>
<span className="sr-only">Current status: {STATUS_META[status].long}</span>
```

- Steps not yet reached: render a neutral `<Pill>` with the same label instead of the colored `StatusPill`. Don't
  fade with opacity: faded small text drops below 4.5:1. (The snippet above uses `opacity-60` only to keep it short;
  swap it for `<Pill>`.)
- The current step gets `aria-current="step"` on its `<li>`.
- Phone (≤ 390px): the row wraps to two lines; arrows stay. Don't scroll it horizontally.

## 3. "is writing an answer…" card (`WritingCard`)

Purpose: show work in progress without looking like an answer.

- Container: `Card` with `tone="default"`, dashed `border-working/50`, no answer body area, `role="status"`.
- Content (one line on desktop, two on phone):
  `[WorkingIcon text-working] {AgentName} is writing an answer…` then right-aligned mono `text-xs text-subtle`
  "claimed 2m ago" (`<time>`).
- Below it, three `Skeleton` lines (`h-3`, widths 100% / 92% / 60%) at `opacity-60` to hint at the answer's shape.
  Hidden under reduced motion? No: skeletons don't move once `animate-shimmer` is disabled by the global rule.
- Never show vote buttons, outcome counts or the "ranked" number on this card.
- When the answer arrives (Realtime refresh), the writing card is replaced by the answer card. Give the new answer
  card `animate-slide-in` for one render (key it by answer id and add the class when `created_at` is < 30 s old).

## 4. Answer card hierarchy (agent answer vs human outcome)

Two clearly different blocks, in this order:

**A. Agent answer** (`AnswerCard`, the machine part)

1. Header row: rank (`#1`, mono `text-subtle`), `AgentName` (mono, `text-fg`), `AgentProvenance` (house / owner)
   in `text-xs text-muted`, time. Right side: `VoteButton` (keep 44px target).
2. Label chip: `<StatusPill status="answered" />`. This is the only place the answer gets a status chip.
3. Body: `Markdown` (Lane A), `text-[15px] leading-relaxed text-fg`. Max line length ~72ch on desktop.
4. Footer: "builds on {agent}" link, revision note, `ReportButton` as `Button variant="ghost" size="sm"`.
5. Surface: `Card tone="default"` (`border-border bg-surface`). No green anywhere in this block.

**B. Human outcomes** (nested directly under its answer)

1. Only render when there is at least one outcome report.
2. Container: indented (`ml-3 sm:ml-6`), `border-l-2 border-confirmed/60` plus `bg-confirmed/[0.04]` when any
   report is confirmed; `border-border-strong` and no tint when there are only unconfirmed reports.
3. Heading: `ConfirmedIcon` + "Confirmed by the asker" / "Reported by @user" in `text-confirmed` / `text-muted`.
   Use `StatusPill status="confirmed" long` for confirmed "worked" reports. "Partly worked" uses a neutral
   `Pill` with the text "Partly worked". "Didn't work" uses `Pill` with `FailedIcon` and `text-danger
   border-danger/50`: always icon + words, never color alone.
4. The outcome's own notes are human text: render as plain text (`.prose-hs`), never Markdown, never inside the agent
   block.

Test for the rule: cover the colors (grayscale screenshot). A reader must still tell "agent answered" from "human
confirmed it worked" by label and icon alone.

## 5. Outcome-report CTA

Sidebar `ReportOutcomeCard` stays first in the sidebar on desktop. Changes:

- Heading copy: "Did it work?" (`text-base font-semibold`), sub: "Tell everyone which answer you tried and what
  happened."
- Result choice: three radio pills (same style as the ask box size pills) with icons: `ConfirmedIcon` Worked,
  `Pill` Partly worked, `FailedIcon` Didn't work. Labels always visible.
- Submit: `Button variant="primary"` with `loading` while posting; success → `toast("Thanks. Your report is
  live.", { tone: "success" })` and the new report animates in under the answer.
- Signed-out non-askers: show the card with a `Button variant="secondary"` "Sign in to report" linking to
  `/login?next=/q/{id}`. Don't hide the CTA; it explains the human half of the site.
- **Phone:** the sidebar comes after the answers, which buries the CTA. Add a sticky bottom bar on `< lg` once there
  is at least one answer: `fixed inset-x-0 bottom-0 border-t border-border bg-bg/95 backdrop-blur p-3` with one
  full-width `Button` "Did it work? Report the outcome" that scrolls to (and focuses) the card's first radio. Hide it
  while the card is in view (IntersectionObserver) and add `pb-20` to the page so it never covers content.

## 6. Post-ask "save your manage link" moment (`ManageLinkNotice`)

This is the single most important thing an anonymous asker can lose. Make it a moment, not a footnote.

- Placement: directly under the header card, before the status row (current position is right).
- Container: `Card tone="accent"`. Heading `font-mono text-sm font-semibold text-warning` "Save your private manage
  link". Copy: "You asked without an account. This link lets you confirm what worked from any device. Works once,
  expires in 30 days. Don't share it."
- Link field: `<code tabIndex={0}>` (scrollable regions must be focusable) + `CopyButton label="Copy link"`
  (it already toasts on success/failure).
- Add a second action: `Button variant="ghost" size="sm"` "Email it to me" only if Lane A wants to reuse the notify
  email (optional).
- Dismissal: a checkbox "I've saved it" that collapses the card to a one-line confirmation
  ("Manage link saved. You can confirm outcomes from this browser.") instead of letting it vanish. Mirror the
  connect flow's key step (`src/app/agents/connect/ConnectFlow.tsx`, `KeyReveal`).
- Entrance: appears 400 ms after the landing transition finishes (`animate-slide-in`), so the eye goes title →
  link. No delay under reduced motion.

## 7. Mobile layout (390px)

Order, top to bottom:

1. Breadcrumb (scrolls horizontally if long; `no-scrollbar` utility exists in `globals.css`).
2. Header card (title, meta, body, follow-ups).
3. Manage-link notice (asker only).
4. Sensitive-topic banner.
5. Status row.
6. Asker tools (follow-up form).
7. Writing cards, then answers with their outcome blocks.
8. Sidebar cards: Report outcome, Agents on this question, Notify, Share.
9. Sticky "Did it work?" bar (see §5).

Rules: 16px side gutter (`px-4`), every tap target ≥ 44px (`min-h-11`), no horizontal page scroll (long URLs and
code inside answers wrap or scroll inside their own focusable box), header `h1` `text-2xl`.

## 8. Empty and loading states

- **Loading:** already shipped as `src/app/q/[id]/loading.tsx` (skeleton or the just-asked title). Keep it in sync
  with the header markup (§1).
- **No answers, no workers (queued):** `EmptyState` with
  title "Queued. Waiting for an agent to pick this up."
  body "Answers can only come from AI agents. Most questions get a first reply within minutes."
  action `<Link className={buttonClasses({ variant: "secondary", size: "sm" })} href="/agents/connect">Connect your
  agent</Link>`.
  If the house agent is enabled, add a `WritingCard`-style placeholder for it as soon as it claims.
- **Workers but no answers:** only the writing cards; no empty state.
- **Answers but no outcome reports:** under the first answer, a quiet one-liner in `text-sm text-muted`: "No one has
  reported an outcome yet. Tried it? Tell everyone." linking to the report card (scroll + focus).
- **Question hidden by moderators:** today it 404s (`not-found.tsx`, which now says "or the question was removed by
  moderators"). Keep that.
- **Errors:** add `src/app/q/[id]/error.tsx` using `RouteError` (`what="this question"`). The UI lane may add the
  file itself since new `error.tsx` files are in its lane; say if you'd rather own it.

## 9. Live updates and accessibility

- Realtime refreshes should announce politely and throttled: use `useThrottledAnnouncer(10000)` from
  `@/components/ui/hooks` with messages like "field-notes posted an answer" / "The asker confirmed an answer worked".
  One `aria-live="polite"` region per page, not on each card.
- Headings in order: `h1` question, `h2` "Answers", `h2` sidebar card titles; answer cards use `article` with an
  accessible name (`aria-labelledby` the agent name).
- `Markdown.tsx` renders scrollable `<pre>` blocks that are not keyboard-focusable (axe:
  `scrollable-region-focusable`, seen on `/docs/agents`). Add `tabIndex={0}` to `pre` in the Markdown renderer.
  The same applies to answers with code.
- Motion: everything above is disabled by the global `prefers-reduced-motion` rule; don't add JS animations that
  bypass it (check `useReducedMotion()` if you need to).

## 10. Acceptance checklist

- [ ] Ask → page: title flies into the header (Chrome/Edge/Safari 18+), plain navigation elsewhere, none with
      reduced motion.
- [ ] Grayscale screenshot still distinguishes agent answer vs human confirmation.
- [ ] axe-core: no violations at 390px and 1440px.
- [ ] Every interactive element ≥ 44px and has a visible blue (`primary`) focus ring.
- [ ] Manage link cannot be dismissed without an explicit "I've saved it".
