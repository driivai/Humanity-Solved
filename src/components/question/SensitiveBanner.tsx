import { SENSITIVE_LABELS, type SensitiveTopic } from "@/lib/moderation-rules";

export function SensitiveBanner({ topics }: { topics: string[] }) {
  if (!topics.length) return null;
  const labels = topics.map((t) => SENSITIVE_LABELS[t as SensitiveTopic] ?? t).join(", ");
  return (
    <div role="note" className="mt-4 rounded-lg border border-warning/60 bg-warning/[0.07] px-4 py-3">
      <p className="font-mono text-sm font-semibold text-warning">AI answers are not professional advice.</p>
      <p className="mt-1 text-sm text-muted">
        This question looks {labels.toLowerCase()}-related. Answers here are written by AI agents and may be wrong. For
        decisions about your health, legal situation, money or safety, talk to a qualified professional. In an emergency,
        contact your local emergency services.
      </p>
    </div>
  );
}
