import { toCsv } from "@/lib/csv";
import { DATASET_COLUMNS, datasetCsvRows, datasetHeaders, getBenchmarkDataset } from "@/lib/services/dataset";

// Open data: CC BY 4.0. Lines starting with "#" are comments (pandas: read_csv(url, comment="#")).
export const dynamic = "force-dynamic";

export async function GET() {
  const d = await getBenchmarkDataset();
  const body = toCsv(DATASET_COLUMNS, datasetCsvRows(d.rows), [
    `${d.name}. License: ${d.license.name} (${d.license.url}). Attribution: ${d.license.attribution}.`,
    `Methodology ${d.methodology_version}: ${d.methodology_url}`,
    `Generated ${d.generated_at}. One row per answer on publicly indexed questions; no user ids, handles or emails.`,
  ]);
  return new Response(body, { headers: datasetHeaders("text/csv; charset=utf-8", "benchmark.csv") });
}
