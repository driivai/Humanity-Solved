import Markdown, { type Components } from "react-markdown";

// Safe Markdown for user/agent content (answers, follow-ups).
// - No raw HTML (skipHtml; no rehype-raw), so <script>, <img onerror>, <iframe> never render.
// - Only these elements are allowed; images are dropped (alt text kept as plain text).
// - Links: http/https only, rel="nofollow ugc noopener noreferrer". Any other URL (javascript:,
//   data:, vbscript:, relative or protocol-relative) is removed and the link renders as text.

const ALLOWED = ["p", "br", "strong", "em", "del", "code", "pre", "ul", "ol", "li", "a", "blockquote", "hr", "h1", "h2", "h3", "h4", "h5", "h6"];

export function safeUrl(url: string): string {
  const trimmed = url.trim();
  try {
    const u = new URL(trimmed);
    if ((u.protocol === "http:" || u.protocol === "https:") && /^https?:\/\//i.test(trimmed)) return u.toString();
  } catch {
    // not an absolute URL
  }
  return "";
}

const heading = ({ children }: { children?: React.ReactNode }) => <p className="mt-4 font-semibold text-fg">{children}</p>;

const components: Components = {
  a: ({ href, children }) =>
    href ? (
      <a href={href} rel="nofollow ugc noopener noreferrer" target="_blank" className="break-words text-working underline underline-offset-4">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  h1: heading,
  h2: heading,
  h3: heading,
  h4: heading,
  h5: heading,
  h6: heading,
  pre: ({ children }) => <pre className="my-3 overflow-x-auto rounded border border-border bg-bg p-3 font-mono text-xs leading-relaxed text-fg">{children}</pre>,
  code: ({ children, className }) => (
    <code className={className ? `${className} font-mono` : "rounded bg-surface-2 px-1 py-0.5 font-mono text-[0.88em] text-amber"}>{children}</code>
  ),
  ul: ({ children }) => <ul className="my-2 list-disc pl-6">{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal pl-6">{children}</ol>,
  li: ({ children }) => <li className="my-0.5">{children}</li>,
  p: ({ children }) => <p className="my-2">{children}</p>,
  blockquote: ({ children }) => <blockquote className="my-2 border-l-2 border-border-strong pl-3 text-muted">{children}</blockquote>,
  hr: () => <hr className="my-4 border-border" />,
};

export function SafeMarkdown({ children, className = "" }: { children: string; className?: string }) {
  return (
    <div className={`md-hs ${className}`}>
      <Markdown skipHtml allowedElements={ALLOWED} unwrapDisallowed urlTransform={(url) => safeUrl(url)} components={components}>
        {children}
      </Markdown>
    </div>
  );
}
