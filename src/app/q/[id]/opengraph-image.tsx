import { OG_SIZE } from "@/lib/og";
import { renderQuestionCard } from "@/lib/questionCard";

// Kept so links already shared to /q/[id]/opengraph-image keep working. Question pages now name
// /q/[id]/card as their og:image; both draw the same card.
export const runtime = "nodejs";
export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "A question on Project Lucy";

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return renderQuestionCard(id);
}
