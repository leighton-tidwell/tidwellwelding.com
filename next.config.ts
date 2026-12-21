import type { NextConfig } from "next";

/**
 * Response headers every page carries. Each one only removes something a
 * browser would otherwise allow; none restricts what the pages themselves
 * load, so the TikTok, Google Maps and Turnstile embeds are untouched.
 *
 * No script-src/default-src policy here on purpose: those embeds and Next's
 * inline bootstrap need a nonce-based policy tested against every page, which
 * is its own change. `frame-ancestors` is the one CSP directive that is safe
 * alone, because it governs who may frame us, not what we load.
 */
const SECURITY_HEADERS = [
  // A year of HTTPS-only for this host. No includeSubDomains or preload: those
  // bind every subdomain of the zone, including ones this repo does not own.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Nothing frames the site, so the admin login cannot be clickjacked. The
  // X-Frame-Options twin covers browsers that predate frame-ancestors.
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // The time clock reads GPS at each punch, so geolocation stays on for our
  // own origin. The rest are features no page uses, denied to embeds too.
  {
    key: "Permissions-Policy",
    value: "geolocation=(self), camera=(), microphone=(), payment=(), usb=()",
  },
];

const nextConfig: NextConfig = {
  // The floating dev badge sits over the admin console's bottom tab bar on a
  // phone-sized window and swallows taps on the first tab. Compile and runtime
  // errors still surface without it.
  devIndicators: false,
  images: {
    // Assets are pre-optimized at build time; no Cloudflare image resizing.
    unoptimized: true,
  },
  // No reason to tell scanners which framework to look up exploits for.
  poweredByHeader: false,
  headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      // /admin URLs carry the access key and one-time set-password tokens in
      // the query string; never send any part of them to another site. Listed
      // last so it overrides the site-wide policy above.
      {
        source: "/admin/:path*",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
    ];
  },
};

export default nextConfig;

import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

initOpenNextCloudflareForDev();
