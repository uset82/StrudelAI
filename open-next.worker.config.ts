import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// Load this config explicitly so Wrangler runs the custom build before deployment.
export default defineCloudflareConfig();
