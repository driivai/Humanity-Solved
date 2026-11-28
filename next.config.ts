import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Docs pages read these files at runtime; make sure they ship with the server bundle.
  outputFileTracingIncludes: {
    "/docs/agents": ["./docs/agents.md"],
    "/content-license": ["./CONTENT-LICENSE.md"],
    "/openapi.yaml": ["./docs/openapi.yaml"],
    "/q/[id]/opengraph-image": ["./src/assets/fonts/*.woff"],
    "/agents/[name]/opengraph-image": ["./src/assets/fonts/*.woff"],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
