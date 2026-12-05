import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The hosted route does not need repository reference assets.
  outputFileTracingExcludes: {
    "/api/studio/v1/**": ["docs/**", "NEWCHANGES/**", "*.pdf", "*.png"],
  },
  // Ensure Turbopack uses this project as the root (avoids picking D:\ by mistake)
  turbopack: {
    root: __dirname,
  },
};

export default nextConfig;
