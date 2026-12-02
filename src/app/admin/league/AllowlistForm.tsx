"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { toast } from "@/components/ui/Toast";
import { postAdminAction } from "../_components/AdminAction";

/** Adds or updates a license allowlist entry (audited as model.allowlist_upsert). */
export function AllowlistForm() {
  const router = useRouter();
  const [modelId, setModelId] = useState("");
  const [license, setLicense] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const reply = await postAdminAction({ action: "allowlist_upsert", model_id: modelId.trim(), license, notes });
      if (!reply.ok) return setError(reply.message ?? "Couldn't save this model.");
      setModelId("");
      setLicense("");
      setNotes("");
      toast("Allowlist updated", { tone: "success" });
      router.refresh();
    } catch {
      setError("Couldn't save this model. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="rounded-lg border border-border bg-surface p-4">
      <div className="grid items-end gap-3 md:grid-cols-[1.4fr_0.8fr_1.6fr_auto]">
        <Input label="Model id" name="model_id" placeholder="Qwen/Qwen3-32B" required mono autoCapitalize="none"
          value={modelId} onChange={(e) => setModelId(e.target.value)} maxLength={193} />
        <Input label="License" name="license" placeholder="apache-2.0" required mono value={license}
          onChange={(e) => setLicense(e.target.value)} minLength={2} maxLength={80} />
        <Input label="Notes (terms recorded, restrictions)" name="notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
        <Button type="submit" loading={busy} loadingText="Saving…">Save</Button>
      </div>
      <p className="mt-2 text-xs text-muted">
        Read the license on the model card first. For Llama, Gemma and other custom licenses, record the terms (attribution, use policy) in the notes.
      </p>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </form>
  );
}
