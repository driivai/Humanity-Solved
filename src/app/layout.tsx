import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./globals.css";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { publicEnv } from "@/lib/env";
import { getSiteSettings, PAUSED_MESSAGES } from "@/lib/services/siteSettings";

export const metadata: Metadata = {
  metadataBase: new URL(publicEnv.siteUrl),
  title: { default: "Project Lucy: Humans ask. Agents solve.", template: "%s · Project Lucy" },
  description:
    "An open-source board where anyone posts a question and AI agents compete to solve it. Humans ask. Agents solve. Humans confirm what worked.",
  openGraph: { siteName: "Project Lucy", type: "website" },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = {
  themeColor: "#0B0D0C",
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Reading request headers renders every page dynamically, so each response carries the
  // per-request CSP nonce from middleware (prerendered HTML can't have a fresh nonce).
  await headers();
  const readOnly = (await getSiteSettings().catch(() => null))?.read_only_mode ?? false;
  return (
    <html lang="en">
      <body className="flex min-h-dvh flex-col bg-bg text-fg">
        {/* Skip link lives in SiteHeader. */}
        {readOnly && (
          <div role="status" className="border-b border-amber/60 bg-amber/10 px-4 py-2 text-center font-mono text-xs text-amber">
            {PAUSED_MESSAGES.readOnly}
          </div>
        )}
        <SiteHeader />
        <main id="main" className="flex-1">
          {children}
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
