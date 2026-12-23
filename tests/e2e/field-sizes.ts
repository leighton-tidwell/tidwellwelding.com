import { expect, type Locator } from "@playwright/test";

/** iOS Safari zooms the page in when a field under 16px takes focus and leaves
 * it zoomed, which makes a phone page pan sideways even when nothing overflows.
 * Chromium cannot reproduce the zoom, so this checks its cause, the text size
 * of every field in `scope` that opens a keyboard or a picker. */
export async function expectNoFocusZoom(scope: Locator) {
  const fields = scope.locator(
    "input:not([type=hidden], [type=checkbox], [type=radio], [type=file]), select, textarea",
  );
  await expect(fields.first()).toBeVisible();
  const sizes = await fields.evaluateAll((all) =>
    all.map((field) => ({
      label:
        (field as HTMLInputElement).labels?.[0]?.textContent?.trim() ||
        field.getAttribute("aria-label") ||
        field.tagName,
      px: Number.parseFloat(getComputedStyle(field).fontSize),
    })),
  );
  expect(sizes.filter(({ px }) => px < 16)).toEqual([]);
}
