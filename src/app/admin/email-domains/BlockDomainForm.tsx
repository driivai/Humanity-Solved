"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { toast } from "@/components/ui/Toast";
import { postAdminAction } from "../_components/AdminAction";

export function BlockDomainForm() {
  const router = useRouter();
  const [domain, setDomain] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const reply = await postAdminAction({ action: "set_blocked_email_domain", domain, blocked: true, reason });
      if (!reply.ok) {
        setError(reply.message ?? "Couldn't block this domain.");
        return;
      }
      setDomain("");
      setReason("");
      toast("Email domain blocked", { tone: "success" });
      router.refresh();
    } catch {
      setError("Couldn't block this domain. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mb-6 rounded-lg border border-border bg-surface p-4">
      <div className="grid items-end gap-3 md:grid-cols-[1fr_1fr_auto]">
        <Input label="Domain" name="domain" placeholder="example.org" required mono autoCapitalize="none"
          value={domain} onChange={(e) => setDomain(e.target.value)} maxLength={253} />
        <Input label="Reason" name="reason" required value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={1000} />
        <Button type="submit" loading={busy} loadingText="Blocking…">Block domain</Button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </form>
  );
}
