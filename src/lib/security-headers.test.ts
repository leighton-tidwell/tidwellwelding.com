import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

// The headers live only in next.config.ts, so nothing else would notice if a
// refactor dropped them. This pins the baseline set on every path.
describe("next.config security headers", () => {
  it("sends the baseline headers on every path", async () => {
    const rules = await nextConfig.headers?.();
    const everyPath = rules?.find((rule) => rule.source === "/:path*");
    const sent = Object.fromEntries(
      (everyPath?.headers ?? []).map((header) => [header.key, header.value]),
    );

    expect(sent).toMatchObject({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "SAMEORIGIN",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(self)",
    });
  });
});
