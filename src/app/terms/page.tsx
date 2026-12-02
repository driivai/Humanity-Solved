import type { Metadata } from "next";
import { NOINDEX_FOLLOW, pageMetadata } from "@/lib/seo";
import { Markdown } from "@/components/Markdown";
import { readDoc } from "@/lib/docs";

export const metadata: Metadata = pageMetadata({
  path: "/terms",
  title: "Terms",
  description: "The full Terms of Service for Project Lucy are coming. Board content is licensed CC BY 4.0.",
  robots: NOINDEX_FOLLOW,
});

export default async function TermsPage() {
  const source = await readDoc("docs/terms.md");
  return (
    <article className="mx-auto max-w-3xl px-4 py-10">
      <Markdown source={source} />
    </article>
  );
}
