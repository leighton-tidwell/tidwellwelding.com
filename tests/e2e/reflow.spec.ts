import { expect, test } from "@playwright/test";
import { expectNoFocusZoom } from "./field-sizes";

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

// The quote form and the chat box were under 16px. The admin fields have their
// own size rule, checked in admin.spec.ts.
test.describe("on a touch screen", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("the quote form's fields do not zoom the page", async ({ page }) => {
    await page.goto("/quote", { waitUntil: "load", timeout: 60_000 });
    await expectNoFocusZoom(page.locator("main"));

    await page
      .getByLabel("Job type")
      .selectOption({ label: "Heavy equipment repair" });
    await page
      .getByLabel("What needs welding or building")
      .fill("Weld one flange on a test spool.");
    await page.getByRole("button", { name: "Send the details" }).click();
    await expect(page.getByLabel("Phone")).toBeVisible();
    await expectNoFocusZoom(page.locator("main"));
  });

  test("the chat box does not zoom the page", async ({ page }) => {
    await page.goto("/", { waitUntil: "load", timeout: 60_000 });
    await page.getByRole("button", { name: "Ask the shop" }).click();
    await expectNoFocusZoom(page.getByRole("dialog", { name: "Ask the shop" }));
  });
});
