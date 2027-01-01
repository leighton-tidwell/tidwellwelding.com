import { afterEach, expect, test, vi } from "vitest";
import { SITE_URL } from "../../src/lib/business";
import { LIVE_URL } from "./signPapers";
import { siteWithFiles } from "./siteAddress";

const OTHER = "https://made-up.convex.cloud";

afterEach(() => {
  vi.unstubAllEnvs();
});

const siteOf = (backend: string, own?: string) => {
  vi.stubEnv("CONVEX_CLOUD_URL", backend);
  vi.stubEnv("ADMIN_SITE_URL", own);
  return siteWithFiles();
};

test("the live backend asks the live site, whatever its own setting says", () => {
  expect(siteOf(LIVE_URL)).toBe(SITE_URL);
  expect(siteOf(LIVE_URL, "https://preview.example.com")).toBe(SITE_URL);
});

test.each([
  ["https://preview.example.com", "https://preview.example.com"],
  ["https://preview.example.com/", "https://preview.example.com"],
  ["HTTPS://Preview.Example.com", "https://preview.example.com"],
  ["http://localhost:3000", "http://localhost:3000"],
  ["https://localhost:3000", "https://localhost:3000"],
  // Another name that only ends alike.
  ["https://nottidwellwelding.com", "https://nottidwellwelding.com"],
])("another backend asks its own site: %s", (own, site) => {
  expect(siteOf(OTHER, own)).toBe(site);
});

test.each([
  undefined,
  "",
  "preview.example.com",
  "http://preview.example.com",
  "http://127.0.0.1:3000",
  "http://localhost.example.com",
  "ftp://localhost",
  "https://preview.example.com:8443",
  "https://somebody@preview.example.com",
  "https://somebody:word@preview.example.com",
  "https://preview.example.com/admin",
  "https://preview.example.com/?a=1",
  "https://preview.example.com/#a",
  "https://tidwellwelding.com",
  "https://tidwellwelding.com.",
  "https://TidwellWelding.com",
  "https://www.tidwellwelding.com",
  "https://a.b.TIDWELLWELDING.COM./",
])("another backend has no site with: %s", (own) => {
  expect(siteOf(OTHER, own)).toBeNull();
});

test("a backend without an address is not the live one", () => {
  vi.stubEnv("CONVEX_CLOUD_URL", undefined);
  vi.stubEnv("ADMIN_SITE_URL", undefined);
  expect(siteWithFiles()).toBeNull();
});
