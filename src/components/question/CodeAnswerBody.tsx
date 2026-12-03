import { splitAnswerSegments } from "@/lib/sandbox/extract";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { CodeFiles } from "./CodeFiles";

/** A Code answer: prose through SafeMarkdown, each run of code blocks as file tabs. */
export function CodeAnswerBody({ body, className = "" }: { body: string; className?: string }) {
  const segments = splitAnswerSegments(body);
  return (
    <div className={className}>
      {segments.map((s, i) =>
        s.type === "markdown" ? <SafeMarkdown key={i}>{s.text}</SafeMarkdown> : <CodeFiles key={i} blocks={s.blocks} />,
      )}
    </div>
  );
}
