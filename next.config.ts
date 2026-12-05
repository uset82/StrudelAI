import type { NextConfig } from "next";

// Tracing the development file store's configurable path can include project
// reference assets in hosted routes. Those assets are not server dependencies.
const hostedRouteTraceExcludes = ["docs/**", "NEWCHANGES/**", "*.pdf", "*.png"];

const nextConfig: NextConfig = {
  // The hosted route does not need repository reference assets.
  outputFileTracingExcludes: {
    "/api/studio/v1/**": ["docs/**", "NEWCHANGES/**", "*.pdf", "*.png"],
  },
  // Ensure Turbopack uses this project as the root (avoids picking D:\ by mistake)
  turbopack: {
    root: __dirname,
  },
  outputFileTracingExcludes: {
    "/api/studio/v1/**": hostedRouteTraceExcludes,
    "/api/strudel-plugin/**": hostedRouteTraceExcludes,
    "/mcp": hostedRouteTraceExcludes,
  },
};

export default nextConfig;
