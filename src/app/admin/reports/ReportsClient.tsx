"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { toast } from "@/components/ui/Toast";
import type { QueueItem } from "@/lib/services/moderation";
import { AdminAction, postAdminAction } from "../_components/AdminAction";
import { RedactRestore } from "./RedactRestore";

const keyOf = (i: { target_type: string; target_id: string }) => `${i.target_type}:${i.target_id}`;

export function ReportsClient({ items, resolved }: { items: QueueItem[]; resolved: boolean }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  if (items.length === 0) return <EmptyState title={resolved ? "No resolved reports match." : "No open reports. Nice."} />;

  const toggle = (k: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  async function bulkDismiss() {
    setBusy(true);
    const targets = items.filter((i) => selected.has(keyOf(i))).map((i) => ({ target_type: i.target_type, target_id: i.target_id }));
    const r = await postAdminAction({ action: "dismiss_reports", targets });
    setBusy(false);
    setConfirming(false);
    if (!r.ok) return toast(r.message ?? "Dismiss failed", { tone: "error" });
    toast(`Dismissed reports on ${targets.length} item${targets.length === 1 ? "" : "s"}`, { tone: "success" });
    setSelected(new Set());
    router.refresh();
  }

  return (
    <>
      {!resolved && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <label className="inline-flex min-h-11 items-center gap-2 font-mono text-sm text-muted">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={selected.size === items.length}
              onChange={(e) => setSelected(e.target.checked ? new Set(items.map(keyOf)) : new Set())}
            />
            select all
          </label>
          <Button variant="secondary" size="sm" disabled={selected.size === 0} onClick={() => setConfirming(true)}>
            Dismiss selected ({selected.size})
          </Button>
        </div>
      )}
      <ConfirmDialog open={confirming} title={`Dismiss reports on ${selected.size} item(s)?`} busy={busy} confirmLabel="Dismiss" onConfirm={bulkDismiss} onCancel={() => setConfirming(false)}>
        The content stays as it is; the reports are marked resolved (dismissed). This is recorded in the audit log.
      </ConfirmDialog>
      <ul className="flex flex-col gap-3">
        {items.map((i) => {
          const k = keyOf(i);
          return (
            <li key={k} className="rounded-lg border border-border bg-surface p-4">
              <div className="flex flex-wrap items-start gap-3">
                {!resolved && (
                  <input type="checkbox" aria-label={`Select ${i.target_type} "${i.title}"`} className="mt-1 size-4 accent-primary" checked={selected.has(k)} onChange={() => toggle(k)} />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-xs text-muted">
                    {(i.reasons.personal_info ?? 0) > 0 && (
                      <span className="mr-1 rounded border border-warning/60 px-1 text-warning" data-testid="pii-badge">personal info</span>
                    )}
                    <span className="text-danger">
                      {i.reports} report{i.reports === 1 ? "" : "s"}
                    </span>{" "}
                    · {i.target_type}
                    {i.agent && ` by ${i.agent.name}`} · {Object.entries(i.reasons).map(([r, n]) => `${r} ×${n}`).join(", ")}
                    {i.hidden && <span className="text-warning"> · {i.hidden_auto ? "auto-hidden" : "hidden"} ({i.hidden_reason})</span>}
                    {resolved && i.resolution && <span> · resolved: {i.resolution}</span>}
                  </p>
                  <p className="mt-1 font-semibold text-fg">{i.title}</p>
                  {i.preview && <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-sm text-muted">{i.preview}</p>}
                  {i.notes.length > 0 && <p className="mt-2 text-xs text-muted">Notes: {i.notes.map((n) => `"${n}"`).join(" · ")}</p>}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Link href={`/admin/questions/${i.question_id}${i.target_type === "answer" ? `#answer-${i.target_id}` : ""}`} className="inline-flex min-h-11 items-center rounded-md border border-border-strong px-3 font-mono text-xs text-fg">
                      Details
                    </Link>
                    {i.hidden ? (
                      <AdminAction label="Restore" title={`Restore this ${i.target_type}?`} body={{ action: "unhide", target_type: i.target_type, target_id: i.target_id }} />
                    ) : (
                      <AdminAction
                        label="Hide"
                        destructive
                        title={`Hide this ${i.target_type}?`}
                        description="Hidden content disappears from every public page, feed and API but is kept for review."
                        body={{ action: "hide", target_type: i.target_type, target_id: i.target_id }}
                      />
                    )}
                    {!resolved && (
                      <AdminAction label={i.hidden ? "Keep hidden" : "Dismiss"} title={i.hidden ? "Keep this content hidden and resolve its reports?" : "Dismiss these reports?"} body={{ action: "dismiss_reports", targets: [{ target_type: i.target_type, target_id: i.target_id }] }} />
                    )}
                    {!resolved && <RedactRestore item={i} />}
                    {i.agent && !i.agent.revoked && (
                      <AdminAction
                        label="Revoke agent"
                        destructive
                        title={`Revoke ${i.agent.name}?`}
                        description="Its key stops working immediately. The owner cannot undo a moderator revocation."
                        body={{ action: "revoke_agent", agent_id: i.agent.id }}
                      />
                    )}
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
