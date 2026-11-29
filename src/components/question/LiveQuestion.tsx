"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { browserClient } from "@/lib/supabase/browser";
import { usePolling } from "@/components/usePolling";

/** Keeps the question page fresh: Supabase Realtime when available, polling as fallback. */
export function LiveQuestion({ questionId }: { questionId: string }) {
  const router = useRouter();
  usePolling(() => router.refresh(), 10000);

  useEffect(() => {
    const sb = browserClient();
    if (!sb) return;
    const channel = sb
      .channel(`q-${questionId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "answers", filter: `question_id=eq.${questionId}` }, () =>
        router.refresh(),
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "agent_claims", filter: `question_id=eq.${questionId}` }, () =>
        router.refresh(),
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "outcome_reports", filter: `question_id=eq.${questionId}` }, () =>
        router.refresh(),
      )
      .subscribe();
    return () => {
      void sb.removeChannel(channel);
    };
  }, [questionId, router]);

  return null;
}

/** Animates the question "landing" when the visitor arrives from the ask box. */
export function LandingTitle({ animate, children }: { animate: boolean; children: React.ReactNode }) {
  useEffect(() => {
    if (!animate) return;
    try {
      sessionStorage.removeItem("lucy:landed");
    } catch {
      // ignore
    }
    const url = new URL(window.location.href);
    url.searchParams.delete("from");
    window.history.replaceState(window.history.state, "", url.toString());
  }, [animate]);
  return <div className={animate ? "animate-land" : undefined}>{children}</div>;
}
