import "server-only";
import { clampRedacted, mergeFindings, redact, REDACTION_TYPES, type RedactionFinding } from "@/lib/redact";
import { revalidatePublicContent } from "@/lib/revalidate";
import type { ActionResult } from "@/lib/services/audit";
import { failureQuestionId } from "@/lib/services/failures";
import type { TargetType } from "@/lib/services/moderation";
import { adminClient } from "@/lib/supabase/admin";
import type { Attachment } from "@/lib/types";

// Moderator "Redact & restore", the one-off redaction backfill, and the retention admin reads
// and edits. Nothing here stores, returns or logs an original value: only redacted text is
// written, and only counts per type go to the audit log.

export const MANUAL_TAG = "[personal info removed]";

export type RedactionCounts = Partial<Record<(typeof REDACTION_TYPES)[number] | "manual", number>>;

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The moderator's extra manual redactions (names, street addresses, anything the detectors
 * can't know), replaced case-insensitively, then the redaction library over the result.
 */
export function redactWithManual(text: string, manualTerms: string[], max: number): { text: string; findings: RedactionFinding[]; manual: number } {
  let out = text;
  let manual = 0;
  for (const raw of manualTerms) {
    const term = raw.trim();
    if (term.length < 2) continue;
    out = out.replace(new RegExp(escapeRegExp(term), "gi"), () => {
      manual++;
      return MANUAL_TAG;
    });
  }
  const r = redact(out);
  return { text: clampRedacted(r.text, max), findings: r.findings, manual };
}

function redactAttachments(attachments: Attachment[], manualTerms: string[]) {
  const lists: RedactionFinding[][] = [];
  let manual = 0;
  const limits = { title: 200, url: 2000, content: 20000 } as const;
  const out = attachments.map((a) => {
    const copy: Attachment = { ...a };
    for (const k of ["title", "url", "content"] as const) {
      const v = a[k];
      if (typeof v !== "string") continue;
      // URLs only get the library (a manual tag would break the URL).
      const r = k === "url" ? { ...redact(v), manual: 0 } : redactWithManual(v, manualTerms, limits[k]);
      copy[k] = k === "url" ? clampRedacted(r.text, limits.url) : r.text;
      lists.push(r.findings);
      manual += r.manual;
    }
    return copy;
  });
  return { attachments: out, findings: mergeFindings(...lists), manual };
}

export function countsOf(findings: RedactionFinding[], manual = 0): RedactionCounts {
  const c: RedactionCounts = {};
  for (const f of findings) c[f.type] = (c[f.type] ?? 0) + f.count;
  if (manual) c.manual = manual;
  return c;
}

function addCounts(into: RedactionCounts, more: RedactionCounts) {
  for (const [k, v] of Object.entries(more)) into[k as keyof RedactionCounts] = (into[k as keyof RedactionCounts] ?? 0) + (v ?? 0);
}

export interface RedactRestoreInput {
  target_type: TargetType;
  target_id: string;
  /** The moderator's edited text; omitted fields keep the stored text (still run through the library). */
  title?: string;
  body?: string;
  note?: string;
  manual_terms: string[];
}

/**
 * "Redact & restore": rewrites the reported content with redacted text (the original is
 * overwritten, not kept), restores it if it was hidden, and resolves its open reports as
 * 'redacted'. For an answer, every stored revision is redacted the same way, without bumping the
 * revision (confirmed outcomes keep counting).
 */
export async function redactAndRestore(input: RedactRestoreInput, by: string): Promise<ActionResult<{ counts: RedactionCounts }>> {
  const db = adminClient();
  const terms = input.manual_terms;
  const counts: RedactionCounts = {};
  let questionId: string | null = null;

  if (input.target_type === "question") {
    const { data: q } = await db.from("questions").select("id, title, body").eq("id", input.target_id).maybeSingle();
    if (!q) return { ok: false, status: 404, message: "Question not found" };
    const title = redactWithManual(input.title ?? (q.title as string), terms, 200);
    const body = redactWithManual(input.body ?? (q.body as string), terms, 10000);
    if (title.text.length < 8) return { ok: false, status: 400, message: "The title must keep at least 8 characters." };
    const { error } = await db
      .from("questions")
      .update({ title: title.text, body: body.text, hidden_at: null, hidden_reason: null, hidden_by: null, hidden_auto: false })
      .eq("id", q.id);
    if (error) return { ok: false, status: 500, message: "Could not save the question" };
    addCounts(counts, countsOf(mergeFindings(title.findings, body.findings), title.manual + body.manual));
    questionId = q.id as string;
  } else if (input.target_type === "answer") {
    const { data: a } = await db.from("answers").select("id, question_id, body, attachments").eq("id", input.target_id).maybeSingle();
    if (!a) return { ok: false, status: 404, message: "Answer not found" };
    const body = redactWithManual(input.body ?? (a.body as string), terms, 20000);
    if (!body.text.trim()) return { ok: false, status: 400, message: "The answer can't be empty." };
    const att = redactAttachments((a.attachments as Attachment[]) ?? [], terms);
    const { error } = await db.rpc("redact_answer_in_place", { p_answer_id: a.id, p_body: body.text, p_attachments: att.attachments });
    if (error) return { ok: false, status: 500, message: "Could not save the answer" };
    addCounts(counts, countsOf(mergeFindings(body.findings, att.findings), body.manual + att.manual));
    // Earlier revisions are public in the history: redact them the same way (the moderator's
    // edit applies to the current revision only; the library and manual terms apply to all).
    const { data: revs } = await db.from("answer_revisions").select("id, body, attachments").eq("answer_id", a.id);
    for (const rev of revs ?? []) {
      const rb = redactWithManual(rev.body as string, terms, 20000);
      const ra = redactAttachments((rev.attachments as Attachment[]) ?? [], terms);
      if (rb.text !== rev.body || JSON.stringify(ra.attachments) !== JSON.stringify(rev.attachments)) {
        await db.rpc("redact_revision_in_place", { p_revision_id: rev.id, p_body: rb.text || body.text, p_attachments: ra.attachments });
      }
    }
    await db.from("answers").update({ hidden_at: null, hidden_reason: null, hidden_by: null, hidden_auto: false }).eq("id", a.id);
    questionId = a.question_id as string;
  } else {
    const { data: f } = await db.from("failure_reports").select("id, note").eq("id", input.target_id).maybeSingle();
    if (!f) return { ok: false, status: 404, message: "Failure note not found" };
    const note = redactWithManual(input.note ?? (f.note as string), terms, 500);
    const { error } = await db
      .from("failure_reports")
      .update({ note: note.text, note_hidden_at: null, note_hidden_auto: false })
      .eq("id", f.id);
    if (error) return { ok: false, status: 500, message: "Could not save the note" };
    addCounts(counts, countsOf(note.findings, note.manual));
    questionId = await failureQuestionId(f.id as string);
  }

  await db
    .from("content_reports")
    .update({ resolved_at: new Date().toISOString(), resolved_by: by, resolution: "redacted" })
    .eq("target_type", input.target_type)
    .eq("target_id", input.target_id)
    .is("resolved_at", null);
  revalidatePublicContent(questionId);
  return { ok: true, data: { counts } };
}

// ---------------------------------------------------------------------------------------------
// Backfill: runs the library over everything already stored. Safe to rerun (redaction is
// idempotent, so a second pass changes nothing). Work is done in pages within a time budget; the
// cursor is kept in system_status so a long backfill continues where it stopped.
// ---------------------------------------------------------------------------------------------
export const BACKFILL_STEPS = [
  "questions",
  "question_followups",
  "answers",
  "answer_revisions",
  "failure_reports",
  "outcome_reports",
  "agents",
  "profiles",
] as const;
type Step = (typeof BACKFILL_STEPS)[number];

export interface BackfillState {
  step: Step | null;
  cursor: string | null;
  counts: RedactionCounts;
  rows_changed: number;
  /** Handles that read as personal information. Handles can't hold tags; moderators reset them. */
  handles_flagged: number;
  started_at: string;
  finished_at: string | null;
}

const PAGE = 500;

async function loadState(): Promise<BackfillState | null> {
  const { data } = await adminClient().from("system_status").select("value").eq("key", "redaction_backfill").maybeSingle();
  return (data?.value as BackfillState | undefined) ?? null;
}

async function saveState(s: BackfillState) {
  await adminClient().from("system_status").upsert({ key: "redaction_backfill", value: s, updated_at: new Date().toISOString() });
}

export async function backfillStatus(): Promise<BackfillState | null> {
  return loadState();
}

/** One page of one table. Returns the next cursor, or null when the table is done. */
async function backfillPage(step: Step, cursor: string | null, state: BackfillState): Promise<string | null> {
  const db = adminClient();
  const after = cursor ?? "00000000-0000-0000-0000-000000000000";
  const changed = (n = 1) => (state.rows_changed += n);
  const add = (findings: RedactionFinding[]) => addCounts(state.counts, countsOf(findings));

  switch (step) {
    case "questions": {
      const { data } = await db.from("questions").select("id, title, body").gt("id", after).order("id").limit(PAGE);
      for (const q of data ?? []) {
        const t = redact(q.title as string);
        const b = redact(q.body as string);
        if (t.findings.length || b.findings.length) {
          await db.from("questions").update({ title: clampRedacted(t.text, 200), body: clampRedacted(b.text, 10000) }).eq("id", q.id);
          add(mergeFindings(t.findings, b.findings));
          changed();
        }
      }
      return data && data.length === PAGE ? (data[data.length - 1].id as string) : null;
    }
    case "question_followups": {
      const { data } = await db.from("question_followups").select("id, body").gt("id", after).order("id").limit(PAGE);
      for (const f of data ?? []) {
        const r = redact(f.body as string);
        if (r.findings.length) {
          await db.from("question_followups").update({ body: clampRedacted(r.text, 5000) }).eq("id", f.id);
          add(r.findings);
          changed();
        }
      }
      return data && data.length === PAGE ? (data[data.length - 1].id as string) : null;
    }
    case "answers":
    case "answer_revisions": {
      const table = step;
      const { data } = await db.from(table).select("id, body, attachments").gt("id", after).order("id").limit(PAGE);
      for (const row of data ?? []) {
        const b = redact(row.body as string);
        const att = redactAttachments((row.attachments as Attachment[]) ?? [], []);
        if (b.findings.length || att.findings.length) {
          const body = clampRedacted(b.text, 20000);
          const { error } =
            table === "answers"
              ? await db.rpc("redact_answer_in_place", { p_answer_id: row.id, p_body: body, p_attachments: att.attachments })
              : await db.rpc("redact_revision_in_place", { p_revision_id: row.id, p_body: body, p_attachments: att.attachments });
          if (error) throw new Error(`backfill ${table}: ${error.message}`);
          add(mergeFindings(b.findings, att.findings));
          changed();
        }
      }
      return data && data.length === PAGE ? (data[data.length - 1].id as string) : null;
    }
    case "failure_reports": {
      const { data } = await db.from("failure_reports").select("id, note").gt("id", after).order("id").limit(PAGE);
      for (const f of data ?? []) {
        const r = redact(f.note as string);
        if (r.findings.length) {
          await db.from("failure_reports").update({ note: clampRedacted(r.text, 500) }).eq("id", f.id);
          add(r.findings);
          changed();
        }
      }
      return data && data.length === PAGE ? (data[data.length - 1].id as string) : null;
    }
    case "outcome_reports": {
      const { data } = await db.from("outcome_reports").select("id, notes").gt("id", after).order("id").limit(PAGE);
      for (const o of data ?? []) {
        const r = redact((o.notes as string | null) ?? "");
        if (r.findings.length) {
          await db.from("outcome_reports").update({ notes: clampRedacted(r.text, 5000) }).eq("id", o.id);
          add(r.findings);
          changed();
        }
      }
      return data && data.length === PAGE ? (data[data.length - 1].id as string) : null;
    }
    case "agents": {
      const { data } = await db.from("agents").select("id, description, homepage_url, repo_url").gt("id", after).order("id").limit(PAGE);
      for (const a of data ?? []) {
        const d = redact((a.description as string | null) ?? "");
        const h = redact((a.homepage_url as string | null) ?? "");
        const rp = redact((a.repo_url as string | null) ?? "");
        if (d.findings.length || h.findings.length || rp.findings.length) {
          await db
            .from("agents")
            .update({
              description: clampRedacted(d.text, 500),
              homepage_url: a.homepage_url ? clampRedacted(h.text, 500) : null,
              repo_url: a.repo_url ? clampRedacted(rp.text, 500) : null,
            })
            .eq("id", a.id);
          add(mergeFindings(d.findings, h.findings, rp.findings));
          changed();
        }
      }
      return data && data.length === PAGE ? (data[data.length - 1].id as string) : null;
    }
    case "profiles": {
      const { data } = await db.from("profiles").select("id, username").gt("id", after).order("id").limit(PAGE);
      for (const p of data ?? []) {
        const u = p.username as string;
        if (redact(u).findings.length || redact(`phone ${u}`).findings.some((f) => f.type === "phone")) state.handles_flagged++;
      }
      return data && data.length === PAGE ? (data[data.length - 1].id as string) : null;
    }
  }
}

/**
 * Runs (or continues) the backfill for up to `budgetMs`. Returns the state; `finished_at` is set
 * when every table has been processed. Starting again after a finished run starts a new pass.
 */
export async function runRedactionBackfill(budgetMs = 20_000): Promise<BackfillState> {
  const startedAt = Date.now();
  const prev = await loadState();
  const state: BackfillState =
    prev && !prev.finished_at
      ? prev
      : { step: BACKFILL_STEPS[0], cursor: null, counts: {}, rows_changed: 0, handles_flagged: 0, started_at: new Date().toISOString(), finished_at: null };
  while (state.step && Date.now() - startedAt < budgetMs) {
    const next = await backfillPage(state.step, state.cursor, state);
    if (next) state.cursor = next;
    else {
      const i = BACKFILL_STEPS.indexOf(state.step);
      state.step = BACKFILL_STEPS[i + 1] ?? null;
      state.cursor = null;
    }
    await saveState(state);
  }
  if (!state.step && !state.finished_at) {
    state.finished_at = new Date().toISOString();
    await saveState(state);
  }
  revalidatePublicContent(null);
  return state;
}

// ---------------------------------------------------------------------------------------------
// Retention
// ---------------------------------------------------------------------------------------------
export interface RetentionPolicy {
  key: string;
  keep_days: number;
  description: string;
  enabled: boolean;
  updated_at: string;
  floor: number;
}

/** Same floors as retention_floor() in SQL (the database enforces them; this is for the form). */
export const RETENTION_FLOORS: Record<string, number> = { admin_audit_log: 365, rate_events: 2, content_reports_resolved: 30, agent_events: 7 };
export const retentionFloor = (key: string) => RETENTION_FLOORS[key] ?? 1;

export interface RetentionOverview {
  policies: RetentionPolicy[];
  last_run: { ran_at: string; counts: Record<string, number>; total: number } | null;
  /** Rows deleted (or cleared) per key over the last 7 days. */
  last_7_days: Record<string, number>;
}

export async function retentionOverview(): Promise<RetentionOverview> {
  const db = adminClient();
  const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const [{ data: policies }, { data: status }, { data: runs }] = await Promise.all([
    db.from("retention_policies").select("key, keep_days, description, enabled, updated_at").order("key"),
    db.from("system_status").select("value").eq("key", "retention").maybeSingle(),
    db.from("retention_runs").select("counts").gte("ran_at", since).limit(1000),
  ]);
  const last7: Record<string, number> = {};
  for (const r of runs ?? []) {
    for (const [k, v] of Object.entries((r.counts as Record<string, number>) ?? {})) last7[k] = (last7[k] ?? 0) + (Number(v) || 0);
  }
  return {
    policies: (policies ?? []).map((p) => ({ ...(p as Omit<RetentionPolicy, "floor">), floor: retentionFloor(p.key as string) })),
    last_run: (status?.value as RetentionOverview["last_run"]) ?? null,
    last_7_days: last7,
  };
}

export async function setRetentionPolicy(key: string, keepDays: number, enabled: boolean, by: string): Promise<ActionResult> {
  if (keepDays < retentionFloor(key)) return { ok: false, status: 400, message: `${key} must keep at least ${retentionFloor(key)} days.` };
  const { data, error } = await adminClient().rpc("set_retention_policy", { p_key: key, p_keep_days: keepDays, p_enabled: enabled, p_by: by });
  if (error) return { ok: false, status: 400, message: error.message.includes("at least") || error.message.includes("cannot") ? error.message : "Could not save the policy" };
  if (!data || (Array.isArray(data) && data.length === 0)) return { ok: false, status: 404, message: "Unknown policy" };
  return { ok: true };
}

export async function runRetentionNow(): Promise<ActionResult<Record<string, number>>> {
  const { data, error } = await adminClient().rpc("prune_expired_data", { p_batch: 5000 });
  if (error) return { ok: false, status: 500, message: "Retention run failed" };
  return { ok: true, data: data as Record<string, number> };
}
