import { loadEnvConfig } from "@next/env";

// Load .env.test.local / .env.local etc. exactly like Next.js does.
loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
