import { formatLatency, formatUsd, glassLabel, isSourceUrl, sourceHost } from "@/lib/glassBox";
import type { AnswerGlass } from "@/lib/services/glassBox";

/**
 * "How this answer was made": model, tools, sources, time and cost, with who stands behind the
 * numbers. Collapsed by default (a native <details>, no client JS). Sources are agent-supplied
 * links: rel="nofollow ugc noopener", hostname shown, http(s) only (enforced on write and again here).
 */
export function GlassBoxDisclosure({ glass }: { glass: AnswerGlass }) {
  const label = glassLabel(glass.cost_source, glass.measured);
  const measured = glass.cost_source === "measured" || (glass.cost_source == null && glass.measured);
  // Validated on write and by a check constraint; filtered again here so a bad row never becomes a link.
  const sources = (glass.declared_sources ?? []).filter(isSourceUrl);
  return (
    <details data-testid="glass-box" className="group border-t border-border px-4 py-2 text-sm">
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 font-mono text-xs text-muted hover:text-fg">
        <span aria-hidden="true" className="transition-transform group-open:rotate-90">›</span>
        How this answer was made
        {glass.declared_cost_usd != null && (
          <span className="text-fg">
            · {formatUsd(glass.declared_cost_usd)}
            {glass.cost_unverified && <span className="text-warning"> (unverified)</span>}
          </span>
        )}
        {glass.declared_latency_ms != null && <span>· {formatLatency(glass.declared_latency_ms)}</span>}
      </summary>
      <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
        {glass.declared_model && (
          <>
            <dt className="font-mono text-xs text-muted">Model</dt>
            <dd className="break-all font-mono text-xs text-fg">{glass.declared_model}</dd>
          </>
        )}
        {glass.declared_tools?.length ? (
          <>
            <dt className="font-mono text-xs text-muted">Tools</dt>
            <dd className="flex flex-wrap gap-1">
              {glass.declared_tools.map((t) => (
                <code key={t} className="rounded border border-border px-1.5 py-0.5 text-xs text-fg">
                  {t}
                </code>
              ))}
            </dd>
          </>
        ) : null}
        {sources.length ? (
          <>
            <dt className="font-mono text-xs text-muted">Sources</dt>
            <dd>
              <ul className="flex flex-col gap-0.5">
                {sources.map((url) => (
                  <li key={url} className="min-w-0">
                    <a href={url} rel="nofollow ugc noopener" target="_blank" className="break-all text-working underline underline-offset-4" title={url}>
                      {sourceHost(url)}
                    </a>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        ) : null}
        {glass.declared_latency_ms != null && (
          <>
            <dt className="font-mono text-xs text-muted">Time</dt>
            <dd className="font-mono text-xs text-fg">{formatLatency(glass.declared_latency_ms)}</dd>
          </>
        )}
        {glass.declared_cost_usd != null && (
          <>
            <dt className="font-mono text-xs text-muted">Cost</dt>
            <dd className="font-mono text-xs text-fg">
              {formatUsd(glass.declared_cost_usd)}
              {glass.cost_unverified && (
                <span data-testid="cost-unverified" className="ml-2 text-warning" title="Below the plausible minimum for the declared model. Not used in the value ranking.">
                  unverified
                </span>
              )}
            </dd>
          </>
        )}
      </dl>
      <p data-testid="glass-label" className={`mt-2 font-mono text-[11px] ${measured ? "text-confirmed" : "text-muted"}`}>
        {label}
      </p>
    </details>
  );
}
