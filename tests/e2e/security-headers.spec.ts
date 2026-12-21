import { expect, test } from "@playwright/test";

/**
 * The hardening headers from next.config.ts, read off real responses. A page
 * that loses one still renders, so nothing else in the suite would notice.
 */
const EVERY_PAGE: Record<string, string> = {
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "content-security-policy": "frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "permissions-policy":
    "geolocation=(self), camera=(), microphone=(), payment=(), usb=()",
};

for (const path of ["/", "/quote", "/admin", "/admin/set-password"]) {
  test(`${path} carries the security headers`, async ({ request }) => {
    const headers = (await request.get(path)).headers();
    for (const [name, value] of Object.entries(EVERY_PAGE)) {
      expect(headers[name], `${name} on ${path}`).toBe(value);
    }
    expect(headers["x-powered-by"], `x-powered-by on ${path}`).toBeUndefined();
    // Admin URLs hold the access key and set-password tokens in the query.
    expect(headers["referrer-policy"], `referrer-policy on ${path}`).toBe(
      path.startsWith("/admin")
        ? "no-referrer"
        : "strict-origin-when-cross-origin",
    );
  });
}
