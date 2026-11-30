import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/security-e2e",
  outputDir: ".next/playwright-security",
  use: { baseURL: "http://localhost:3000" },
});
