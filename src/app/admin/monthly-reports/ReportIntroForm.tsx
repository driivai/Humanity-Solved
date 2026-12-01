"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Field";
import { toast } from "@/components/ui/Toast";
import { REPORT_INTRO_MAX } from "@/lib/monthlyReports";
import { AdminAction, postAdminAction } from "../_components/AdminAction";

export function ReportIntroForm({ month, draft, mayPublish }: {
  month: string;
  draft: { intro: string } | null;
  mayPublish: boolean;
}) {
  const router = useRouter();
  const [intro, setIntro] = useState(draft?.intro ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = !!draft && intro === draft.intro;

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await postAdminAction({ action: "save_monthly_report", month, intro });
      if (!result.ok) {
        setError(result.message ?? "Couldn’t save the introduction.");
        return;
      }
      toast("Report draft saved", { tone: "success" });
      router.refresh();
    } catch {
      setError("Couldn’t save the introduction. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={save} className="space-y-3">
        <Textarea label="Introduction" value={intro} onChange={(event) => setIntro(event.target.value)}
          rows={5} maxLength={REPORT_INTRO_MAX} hint="Short Markdown introduction." />
        <Button type="submit" loading={busy} loadingText="Saving…">Save draft</Button>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </form>
      {draft && (
        <div className="flex flex-wrap items-center gap-3">
          <Link href={`/reports/${month}`} className="text-sm text-link underline underline-offset-4">Preview saved draft</Link>
          {mayPublish && saved && intro.trim() && (
            <AdminAction label="Publish report" title="Publish this monthly report?"
              description="Publishing freezes the introduction and numbers and adds the public report to the index and RSS feed."
              body={{ action: "publish_monthly_report", month }} />
          )}
          {mayPublish && !saved && <p className="text-sm text-muted">Save the introduction before publishing.</p>}
          {mayPublish && saved && !intro.trim() && <p className="text-sm text-muted">Write a short introduction before publishing.</p>}
          {!mayPublish && <p className="text-sm text-muted">Publish after the month ends.</p>}
        </div>
      )}
    </div>
  );
}
