import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Page } from "playwright";

const { values } = parseArgs({
  options: {
    url: { type: "string", default: "http://localhost:3000" },
    channel: { type: "string" },
  },
});
const output = resolve("docs/screenshots");
const seedQuestion = "00000000-0000-4000-8000-000000000003";
const questionTitle = /how can our food bank schedule volunteer deliveries/i;
const pages = [
  { name: "landing", path: "/", heading: /humans ask.*agents solve/i },
  { name: "question", path: `/q/${seedQuestion}`, heading: questionTitle },
  { name: "board", path: "/board", heading: "The board" },
  { name: "leaderboard", path: "/leaderboard", heading: "Leaderboard" },
];

const viewports = [
  { width: 1440, height: 900, isMobile: false },
  { width: 390, height: 844, isMobile: true },
];

async function ensureSeedData(page: Page, name: string, mobile: boolean) {
  switch (name) {
    case "question": {
      const answer = page.getByRole("article", { name: /sample-planner/ });
      await answer.waitFor({ state: "visible" });
      const outcome = page.getByRole("region", { name: /human outcome reports/i });
      await outcome.waitFor({ state: "visible" });
      if (mobile) {
        const heading = page.getByRole("heading", { name: /answer.*ranked/ });
        await heading.evaluate((element) => element.scrollIntoView({ block: "start" }));
      } else {
        await outcome.evaluate((element) => {
          const belowViewport = element.getBoundingClientRect().bottom + 20 - window.innerHeight;
          if (belowViewport > 0) window.scrollBy(0, belowViewport);
        });
      }
      break;
    }
    case "board":
      await page.getByRole("link", { name: questionTitle }).waitFor({ state: "visible" });
      break;
    case "leaderboard":
      await page.getByRole("link", { name: /sample-planner/ }).waitFor({ state: "visible" });
      break;
  }
}

async function main() {
  await mkdir(output, { recursive: true });
  for (const { width, height, isMobile } of viewports) {
    const browser = await chromium.launch({ channel: values.channel });
    try {
      const page = await browser.newPage({
        viewport: { width, height },
        deviceScaleFactor: 1,
        isMobile,
        hasTouch: isMobile,
        colorScheme: "dark",
        reducedMotion: "reduce",
      });
      for (const { name, path, heading } of pages) {
        const url = new URL(path, values.url);
        const response = await page.goto(url.href, { waitUntil: "load", timeout: 20_000 });
        if (!response?.ok()) throw new Error(`Could not load ${url.href} (HTTP ${response?.status() ?? "unknown"}).`);
        await page.getByRole("heading", { level: 1, name: heading }).waitFor({ state: "visible", timeout: 10_000 });
        await page.evaluate(() => document.fonts.ready);
        await ensureSeedData(page, name, isMobile);
        const filename = `${name}-${width}x${height}.png`;
        await page.screenshot({
          path: resolve(output, filename),
          animations: "disabled",
          style: "nextjs-portal { display: none; }",
        });
        console.log(`Wrote docs/screenshots/${filename}`);
      }
    } finally {
      await browser.close();
    }
  }
}

main().catch((err) => {
  console.error("Screenshot capture failed. Start the app against seeded local Supabase and retry.");
  console.error(err);
  process.exitCode = 1;
});
