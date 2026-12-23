import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The floating dev badge sits over the admin console's bottom tab bar on a
  // phone-sized window and swallows taps on the first tab. Compile and runtime
  // errors still surface without it.
  devIndicators: false,
  experimental: {
    // `next dev` would add reminders to upgrade Next.js to AGENTS.md, so every
    // `make dev` left a change to commit. Dependabot opens the upgrades here.
    agentUpgrade: false,
  },
  images: {
    // Assets are pre-optimized at build time; no Cloudflare image resizing.
    unoptimized: true,
  },
};

export default nextConfig;

import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

initOpenNextCloudflareForDev();
