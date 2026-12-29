import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

const BASELINE = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(self)",
};

/** The headers a Cloudflare `_headers` file attaches under one URL pattern. */
function headersFileRule(text: string, pattern: string) {
  const sent: Record<string, string> = {};
  let inRule = false;
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      inRule = line.trim() === pattern;
      continue;
    }
    if (!inRule) continue;
    const colon = line.indexOf(":");
    sent[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return sent;
}

// Pages get their headers only from next.config.ts, and nothing on screen would
// change if a refactor dropped them. This pins the baseline set on every path.
describe("next.config security headers", () => {
  it("sends the baseline headers on every path", async () => {
    const rules = await nextConfig.headers?.();
    const everyPath = rules?.find((rule) => rule.source === "/:path*");
    const sent = Object.fromEntries(
      (everyPath?.headers ?? []).map((header) => [header.key, header.value]),
    );

    expect(sent).toEqual(BASELINE);
  });

  it("keeps the admin's addresses out of the Referer header", async () => {
    const last = (await nextConfig.headers?.())?.at(-1);
    expect(last?.source).toBe("/admin/:path*");
    expect(last?.headers).toEqual([
      { key: "Referrer-Policy", value: "strict-origin" },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    ]);
  });

  it("sends the opener policy on admin pages only", async () => {
    const rules = await nextConfig.headers?.();
    const withPolicy = rules?.filter((rule) =>
      rule.headers.some(
        (header) => header.key === "Cross-Origin-Opener-Policy",
      ),
    );
    expect(withPolicy?.map((rule) => rule.source)).toEqual(["/admin/:path*"]);
  });
});

// Cloudflare answers for static files (public/ and /_next/static) without
// running the Worker, so next.config.ts cannot reach them; public/_headers does.
describe("public/_headers", () => {
  const file = readFileSync("public/_headers", "utf8");

  it("sends the same baseline headers on every static file", () => {
    expect(headersFileRule(file, "/*")).toEqual(BASELINE);
  });

  it("leaves caching alone", () => {
    expect(file).not.toMatch(/^\s+cache-control\s*:/im);
  });
});
