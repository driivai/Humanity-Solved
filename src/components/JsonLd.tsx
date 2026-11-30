import { serializeJsonLd, type JsonLd as JsonLdData } from "@/lib/jsonld";

/** Renders schema.org JSON-LD. Content is serialized with `serializeJsonLd`, which escapes `<`, `>` and `&`. */
export function JsonLd({ data }: { data: JsonLdData | JsonLdData[] }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />;
}
