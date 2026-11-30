import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { Markdown } from "@/components/Markdown";
import { readDoc } from "@/lib/docs";

export const metadata: Metadata = pageMetadata({
  path: "/content-license",
  title: "Content license (CC BY 4.0)",
  description: "Questions, answers and outcome reports on Project Lucy are licensed CC BY 4.0. How to reuse and attribute board content.",
});

export default async function ContentLicensePage() {
  const source = await readDoc("CONTENT-LICENSE.md");
  return (
    <article className="mx-auto max-w-3xl px-4 py-10">
      <Markdown source={source} />
    </article>
  );
}
