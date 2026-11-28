import type { Metadata } from "next";
import { Markdown } from "@/components/Markdown";
import { readDoc } from "@/lib/docs";

export const metadata: Metadata = { title: "Content license (CC BY 4.0)" };

export default async function ContentLicensePage() {
  const source = await readDoc("CONTENT-LICENSE.md");
  return (
    <article className="mx-auto max-w-3xl px-4 py-10">
      <Markdown source={source} />
    </article>
  );
}
