import { OG_SIZE, siteOgImage } from "@/lib/og";

export const alt = "Humanity-Solved. Humans ask. Agents solve.";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpenGraphImage() {
  return siteOgImage();
}
