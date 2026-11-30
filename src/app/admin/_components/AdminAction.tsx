"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button, type ButtonVariant } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/Toast";

export async function postAdminAction(body: Record<string, unknown>): Promise<{ ok: boolean; data: Record<string, unknown> | null; message?: string }> {
  const res = await fetch("/api/admin/actions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) return { ok: false, data, message: (data?.error as { message?: string } | undefined)?.message ?? "Action failed" };
  return { ok: true, data };
}

/**
 * A button that opens a confirm dialog, collects a reason (required for destructive actions,
 * optional otherwise) and posts one admin action. Every action is audited server-side.
 */
export function AdminAction({
  label,
  title,
  description,
  body,
  destructive = false,
  reasonRequired = destructive,
  confirmHandle,
  confirmLabel,
  variant,
  size = "sm",
  onDone,
}: {
  label: string;
  title: string;
  description?: React.ReactNode;
  body: Record<string, unknown>;
  destructive?: boolean;
  reasonRequired?: boolean;
  /** When set, the admin must type this handle to confirm. */
  confirmHandle?: string;
  confirmLabel?: string;
  variant?: ButtonVariant;
  size?: "sm" | "md";
  onDone?: (data: Record<string, unknown> | null) => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [handle, setHandle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const reasonId = useId();
  const handleId = useId();

  async function confirm() {
    if (reasonRequired && reason.trim().length < 3) return setError("Give a reason (at least 3 characters).");
    if (confirmHandle && handle.trim().replace(/^@/, "").toLowerCase() !== confirmHandle.toLowerCase()) {
      return setError(`Type @${confirmHandle} to confirm.`);
    }
    setBusy(true);
    setError(null);
    const r = await postAdminAction({
      ...body,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
      ...(confirmHandle ? { confirm_handle: handle.trim() } : {}),
    });
    setBusy(false);
    if (!r.ok) return setError(r.message ?? "Action failed");
    setOpen(false);
    setReason("");
    setHandle("");
    toast(`${label}: done`, { tone: "success" });
    onDone?.(r.data);
    router.refresh();
  }

  return (
    <>
      <Button variant={variant ?? (destructive ? "danger" : "secondary")} size={size} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <ConfirmDialog
        open={open}
        title={title}
        destructive={destructive}
        busy={busy}
        confirmLabel={confirmLabel ?? label}
        onConfirm={confirm}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
      >
        {description && <div className="mb-3">{description}</div>}
        <label htmlFor={reasonId} className="font-mono text-xs uppercase tracking-wide text-muted">
          Reason{reasonRequired ? " (required, recorded in the audit log)" : " (optional, recorded in the audit log)"}
        </label>
        <textarea
          id={reasonId}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          maxLength={1000}
          className="mt-1.5 w-full rounded-md border border-border-strong bg-bg px-3 py-2 text-sm text-fg focus-visible:outline-2 focus-visible:outline-primary"
        />
        {confirmHandle && (
          <>
            <label htmlFor={handleId} className="mt-3 block font-mono text-xs uppercase tracking-wide text-muted">
              Type <span className="text-fg">@{confirmHandle}</span> to confirm
            </label>
            <input
              id={handleId}
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              autoComplete="off"
              className="mt-1.5 min-h-11 w-full rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus-visible:outline-2 focus-visible:outline-primary"
            />
          </>
        )}
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}

/** Masked email with an audited "reveal" (the address is shown in memory only). */
export function RevealEmail({ userId, masked }: { userId: string; masked: string | null }) {
  const [email, setEmail] = useState<string | null>(null);
  if (!masked) return <span className="text-subtle">-</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="font-mono text-xs" data-testid="email">
        {email ?? masked}
      </span>
      {!email && (
        <AdminAction
          label="Reveal"
          title="Reveal this email address?"
          description="Revealing writes an entry to the audit log with your reason."
          body={{ action: "reveal_email", user_id: userId }}
          reasonRequired
          variant="ghost"
          onDone={(d) => setEmail(typeof d?.email === "string" ? d.email : null)}
        />
      )}
    </span>
  );
}
