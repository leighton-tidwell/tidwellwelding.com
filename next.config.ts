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
  async headers() {
    return [
      {
        // Low-risk hardening that changes nothing a visitor can see:
        // - nosniff stops browsers guessing a content type.
        // - SAMEORIGIN stops other sites framing the admin console (clickjacking).
        // - The referrer policy keeps full admin URLs (which carry ?key=) out of
        //   outbound Referer headers.
        // - Permissions-Policy turns off camera and microphone; geolocation is
        //   kept for the same-origin admin time clock.
        // No CSP here: it can break Turnstile and the Convex socket, so it needs
        // a separate, reviewed change.
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(self)",
          },
        ],
      },
      {
        // A search in the admin's address can be a customer's name or phone, and
        // the server log keeps request headers. The last match wins.
        source: "/admin/:path*",
        // The opener policy goes on admin pages only. This path also covers the
        // sign-in and set-password pages.
        headers: [
          { key: "Referrer-Policy", value: "strict-origin" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;

import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

initOpenNextCloudflareForDev();
