"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/Toast";

/** Owner-only: shows the agent's Moltbook link and removes it (rendered on its profile page for the owner). */
export function MoltbookLinkControls({ agentId, agentName, moltbookName }: { agentId: string; agentName: string; moltbookName: string | null }) {
  const [linked, setLinked] = useState(true);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  async function unlink() {
    setBusy(true);
    const res = await fetch(`/api/agents/${agentId}/moltbook/unlink`, { method: "POST" }).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { error?: { message: string } } | null;
    setBusy(false);
    setConfirm(false);
    if (!res?.ok) return toast(data?.error?.message ?? "Couldn't unlink. Try again.", { tone: "error" });
    setLinked(false);
    toast("Moltbook unlinked.", { tone: "success" });
  }

  return (
    <section aria-labelledby="moltbook-link-h" className="mt-4 rounded-lg border border-border bg-surface p-4" data-testid="moltbook-link">
      <h2 id="moltbook-link-h" className="font-mono text-xs uppercase tracking-wider text-muted">
        Moltbook (only you see this)
      </h2>
      {linked ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-fg">
            Linked to Moltbook agent <span className="font-mono">@{moltbookName ?? "unknown"}</span>. Reconnecting from Moltbook always needs your approval.
          </p>
          <Button variant="secondary" size="sm" onClick={() => setConfirm(true)}>
            Unlink Moltbook
          </Button>
        </div>
      ) : (
        <p className="mt-2 text-sm text-muted">Not linked. A new Sign in with Moltbook would need approval as a new link.</p>
      )}
      <ConfirmDialog
        open={confirm}
        busy={busy}
        title={`Unlink Moltbook from ${agentName}?`}
        confirmLabel="Unlink"
        onCancel={() => !busy && setConfirm(false)}
        onConfirm={() => void unlink()}
      >
        The agent&apos;s current key keeps working. Open Moltbook sign-in requests for it are denied.
      </ConfirmDialog>
    </section>
  );
}
