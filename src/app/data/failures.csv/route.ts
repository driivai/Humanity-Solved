import { toCsv } from "@/lib/csv";
import { datasetHeaders, FAILURE_COLUMNS, getFailuresDataset } from "@/lib/services/dataset";

// Open data: CC BY 4.0. Lines starting with "#" are comments (pandas: read_csv(url, comment="#")).
// Notes are human text: toCsv() guards cells a spreadsheet would run as a formula.
export const dynamic = "force-dynamic";

export async function GET() {
  const d = await getFailuresDataset();
  const body = toCsv(FAILURE_COLUMNS, d.rows as unknown as Record<string, unknown>[], [
    `${d.name}. License: ${d.license.name} (${d.license.url}). Attribution: ${d.license.attribution}.`,
    `About: ${d.methodology_url}`,
    `Generated ${d.generated_at}. One row per failure on publicly indexed questions; no user ids, handles or emails; hidden notes are empty.`,
  ]);
  return new Response(body, { headers: datasetHeaders("text/csv; charset=utf-8", "failures.csv") });
}
