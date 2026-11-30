import { defineConfig, devices } from "@playwright/test";

const configuredOrigin = process.env.SMOKE_BASE_URL;
if (!configuredOrigin) throw new Error("Set SMOKE_BASE_URL to the deployment origin before running smoke tests.");
const origin = new URL(configuredOrigin);
const local = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
if ((!local && origin.protocol !== "https:") || !["http:", "https:"].includes(origin.protocol) ||
    origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
  throw new Error("SMOKE_BASE_URL must be an HTTPS origin or a loopback development origin.");
}

export default defineConfig({
  testDir: "./tests/smoke",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  use: { baseURL: origin.origin, trace: "off" },
  projects: [{ name: "smoke", use: { ...devices["Desktop Chrome"] } }],
});
