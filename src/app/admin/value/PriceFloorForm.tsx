"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { toast } from "@/components/ui/Toast";
import { postAdminAction } from "../_components/AdminAction";

/** Adds or updates a price floor (audited as model.price_floor_upsert). */
export function PriceFloorForm() {
  const router = useRouter();
  const [pattern, setPattern] = useState("");
  const [floor, setFloor] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = Number(floor);
    if (!Number.isFinite(value) || value <= 0 || value > 100) return setError("Enter a minimum cost in US dollars, above 0 and at most 100.");
    setBusy(true);
    setError(null);
    try {
      const reply = await postAdminAction({ action: "price_floor_upsert", model_pattern: pattern.trim(), min_usd_per_answer: value, notes });
      if (!reply.ok) return setError(reply.message ?? "Couldn't save this floor.");
      setPattern("");
      setFloor("");
      setNotes("");
      toast("Price floor saved", { tone: "success" });
      router.refresh();
    } catch {
      setError("Couldn't save this floor. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="rounded-lg border border-border bg-surface p-4">
      <div className="grid items-end gap-3 md:grid-cols-[1.2fr_0.8fr_1.6fr_auto]">
        <Input label="Model pattern (SQL LIKE, case-insensitive)" name="model_pattern" placeholder="%qwen3-32b%" required mono autoCapitalize="none"
          value={pattern} onChange={(e) => setPattern(e.target.value)} maxLength={120} />
        <Input label="Minimum USD per answer" name="min_usd_per_answer" placeholder="0.00002" required mono inputMode="decimal"
          value={floor} onChange={(e) => setFloor(e.target.value)} />
        <Input label="Notes (where the number comes from)" name="notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
        <Button type="submit" loading={busy} loadingText="Saving…">Save</Button>
      </div>
      <p className="mt-2 text-xs text-muted">
        Keep floors conservative: well under the cheapest real price of one short answer. A declared cost below the strictest matching floor is shown as
        &ldquo;unverified&rdquo; and left out of the Declared value ranking.
      </p>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </form>
  );
}
