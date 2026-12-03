"use client";

import { useRouter } from "next/navigation";
import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Field";
import { toast } from "@/components/ui/Toast";
import { describeFindings, mergeFindings, redact } from "@/lib/redact";
import type { QueueItem } from "@/lib/services/moderation";
import { postAdminAction } from "../_components/AdminAction";

const MANUAL_TAG = "[personal info removed]";

function applyManual(text: string, terms: string[]) {
  let out = text;
  for (const t of terms) {
    if (t.length < 2) continue;
    out = out.replace(new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), MANUAL_TAG);
  }
  return out;
}

/**
 * "Redact & restore": the moderator edits the text, adds manual terms (names, addresses), sees
 * what the library will hide, and saves. The server runs the same library again, overwrites the
 * stored text (no original is kept), restores the item and resolves its reports. Audited.
 */
export function RedactRestore({ item }: { item: QueueItem }) {
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(item.edit.title ?? "");
  const [body, setBody] = useState(item.edit.body ?? item.edit.note ?? "");
  const [manual, setManual] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isNote = item.target_type === "failure_note";
  const terms = useMemo(() => manual.split("\n").map((t) => t.trim()).filter((t) => t.length >= 2).slice(0, 20), [manual]);

  const preview = useMemo(() => {
    const t = item.target_type === "question" ? redact(applyManual(title, terms)) : null;
    const b = redact(applyManual(body, terms));
    return { title: t?.text ?? "", body: b.text, found: describeFindings(mergeFindings(t?.findings ?? [], b.findings)) };
  }, [item.target_type, title, body, terms]);

  async function save() {
    if (reason.trim().length < 3) return setError("Give a reason (at least 3 characters).");
    setBusy(true);
    setError(null);
    const r = await postAdminAction({
      action: "redact_restore",
      target_type: item.target_type,
      target_id: item.target_id,
      ...(item.target_type === "question" ? { title, body } : isNote ? { note: body } : { body }),
      manual_terms: terms,
      reason: reason.trim(),
    });
    setBusy(false);
    if (!r.ok) return setError(r.message ?? "Couldn't save");
    toast("Redacted and restored", { tone: "success" });
    setOpen(false);
    router.refresh();
  }

  if (!open) {
    return (
      <Button variant="accent" size="sm" onClick={() => setOpen(true)} data-testid="redact-restore">
        Redact &amp; restore
      </Button>
    );
  }

  return (
    <div className="mt-3 w-full rounded-md border border-border-strong bg-bg p-3" role="group" aria-labelledby={`${ids}-h`}>
      <h3 id={`${ids}-h`} className="font-mono text-sm text-fg">Redact &amp; restore this {item.target_type.replace("_", " ")}</h3>
      <p className="mt-1 text-xs text-muted">
        Edit the text, add anything else to remove (one per line), then save. The stored text is replaced, no original is kept, and the item is
        restored. For an answer, every earlier revision gets the same redaction. Content already mirrored to GitHub needs separate moderation there.
      </p>
      <div className="mt-3 grid gap-3">
        {item.target_type === "question" && <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />}
        <Textarea label={isNote ? "Note" : "Body"} value={body} onChange={(e) => setBody(e.target.value)} rows={8} maxLength={isNote ? 500 : 20000} />
        <Textarea
          label="Also remove (one per line: names, street addresses, account numbers)"
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          rows={3}
          placeholder={"Jane Doe\n12 Example Street"}
        />
        <div className="rounded-md border border-border bg-surface p-2 text-sm">
          <p className="font-mono text-xs uppercase tracking-wide text-muted">After redaction</p>
          <p className="mt-1 text-xs text-muted" data-testid="redact-preview-summary">
            {preview.found ? `The library will also hide ${preview.found}.` : "The library finds nothing else to hide."}
            {terms.length > 0 && ` ${terms.length} manual term${terms.length === 1 ? "" : "s"}.`}
          </p>
          {preview.title && <p className="mt-2 font-semibold text-fg">{preview.title}</p>}
          <p className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words text-muted">{preview.body}</p>
        </div>
        <Textarea label="Reason (required, recorded in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={1000} />
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" loading={busy} loadingText="Saving…" onClick={save}>Save redacted text and restore</Button>
        <Button size="sm" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}
