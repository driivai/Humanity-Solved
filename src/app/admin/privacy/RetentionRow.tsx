"use client";

import { useState } from "react";
import type { RetentionPolicy } from "@/lib/services/privacy";
import { AdminAction } from "../_components/AdminAction";

/** One editable retention policy (audited as retention.set_policy; floors enforced in SQL too). */
export function RetentionRow({ policy, lastRun, last7, tdClass }: { policy: RetentionPolicy; lastRun: number | null; last7: number; tdClass: string }) {
  const [days, setDays] = useState(String(policy.keep_days));
  const [enabled, setEnabled] = useState(policy.enabled);
  const value = Number(days);
  const valid = Number.isInteger(value) && value >= policy.floor && value <= 3650;
  const changed = value !== policy.keep_days || enabled !== policy.enabled;
  return (
    <tr data-testid={`retention-${policy.key}`}>
      <td className={tdClass}>
        <p className="font-mono text-sm text-fg">{policy.key}</p>
        <p className="text-xs text-muted">{policy.description}</p>
      </td>
      <td className={tdClass}>
        <label className="sr-only" htmlFor={`keep-${policy.key}`}>Days to keep {policy.key}</label>
        <input
          id={`keep-${policy.key}`}
          type="number"
          inputMode="numeric"
          min={policy.floor}
          max={3650}
          value={days}
          onChange={(e) => setDays(e.target.value)}
          className="min-h-11 w-24 rounded-md border border-border-strong bg-bg px-2 font-mono text-sm text-fg"
          aria-invalid={!valid || undefined}
        />
        <p className="mt-1 text-xs text-muted">min {policy.floor}</p>
      </td>
      <td className={tdClass}>
        <label className="inline-flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-primary" checked={enabled} disabled={policy.key === "admin_audit_log"} onChange={(e) => setEnabled(e.target.checked)} />
          <span className="sr-only">Enabled</span>
        </label>
      </td>
      <td className={`${tdClass} text-right font-mono text-sm`}>{lastRun ?? "—"}</td>
      <td className={`${tdClass} text-right font-mono text-sm`}>{last7}</td>
      <td className={tdClass}>
        {changed && valid && (
          <AdminAction
            label="Save"
            title={`Change retention for ${policy.key}?`}
            description={`Keep ${value} days${enabled ? "" : " (disabled: nothing is deleted)"}. Lowering it deletes older rows on the next run.`}
            body={{ action: "retention_set", key: policy.key, keep_days: value, enabled }}
            reasonRequired
          />
        )}
      </td>
    </tr>
  );
}
