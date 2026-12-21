import { expect, test } from "@playwright/test";

test.describe.configure({ timeout: 240_000 });

/**
 * A11y regression guard (WCAG 1.4.10 Reflow, findings P2-11): the axe audit
 * once caught a 47px horizontal overflow at 390px on every route (header
 * toggle pushed off-screen). Fixed via the <=479px wordmark rule in
 * globals.css — this pins the invariant: no route may scroll horizontally
 * at a 390px viewport.
 */
const ROUTES = [
  "/",
  "/services",
  "/services/fabrication",
  "/services/structural",
  "/services/pipe",
  "/services/equipment",
  "/services/mobile",
  "/services/emergency",
  "/services/cnc-plasma-cutting",
  "/work",
  "/about",
  "/contact",
  "/quote",
  "/welder/granbury-tx",
  "/welder/fort-worth-tx",
  "/welder/stephenville-tx",
  "/search",
];

test("no horizontal overflow on any public route at 390px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });

  for (const path of ROUTES) {
    await page.goto(path, { waitUntil: "load", timeout: 60_000 });
    // Give hydration/layout a beat before measuring.
    await page.waitForTimeout(500);

    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));

    expect(
      scrollWidth,
      `${path} overflows horizontally at 390px (scrollWidth ${scrollWidth} > clientWidth ${clientWidth})`,
    ).toBeLessThanOrEqual(clientWidth);
  }
});

test.describe("on a touch screen", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  // iOS Safari zooms the page in when a field under 16px takes focus and
  // leaves it zoomed, which is what makes a phone page pan sideways even
  // when nothing overflows. Chromium cannot reproduce the zoom itself, so
  // this pins its cause, the field text size, on the two places that were
  // under 16px: the first step of the quote form and the chat box. Later
  // quote steps and the admin forms are not measured here.
  const fieldSizes = (page: import("@playwright/test").Page, scope: string) =>
    page
      .locator(`${scope} :is(input, select, textarea)`)
      .evaluateAll((fields) =>
        fields
          .filter(
            (field) =>
              !["hidden", "checkbox", "radio", "file"].includes(
                (field as HTMLInputElement).type,
              ),
          )
          .map((field) => ({
            label:
              (field as HTMLInputElement).labels?.[0]?.textContent?.trim() ||
              field.getAttribute("aria-label") ||
              field.tagName,
            px: Number.parseFloat(getComputedStyle(field).fontSize),
          })),
      );

  test("first quote step fields are at least 16px", async ({ page }) => {
    await page.goto("/quote", { waitUntil: "load", timeout: 60_000 });

    const sizes = await fieldSizes(page, "main");
    expect(sizes.length).toBeGreaterThan(0);
    for (const { label, px } of sizes) {
      expect(px, `${label} is under 16px`).toBeGreaterThanOrEqual(16);
    }
  });

  test("the chat box is at least 16px", async ({ page }) => {
    await page.goto("/", { waitUntil: "load", timeout: 60_000 });
    await page.getByRole("button", { name: "Ask the shop" }).click();
    const panel = page.getByRole("dialog", { name: "Ask the shop" });
    await expect(panel.getByLabel("Ask a question")).toBeVisible();

    const sizes = await fieldSizes(page, '[role="dialog"]');
    expect(sizes.length).toBeGreaterThan(0);
    for (const { label, px } of sizes) {
      expect(px, `${label} is under 16px`).toBeGreaterThanOrEqual(16);
    }
  });
});
