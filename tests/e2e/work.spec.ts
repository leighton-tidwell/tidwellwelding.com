import { expect, test } from "@playwright/test";

test.describe.configure({ timeout: 120_000 });

/** Job-log counts per category (job-log.tsx JOBS array). */
const CATEGORY_COUNTS: { chip: string; count: number }[] = [
  { chip: "Fabrication", count: 2 },
  { chip: "Structural", count: 2 },
  { chip: "Equipment", count: 1 },
  { chip: "Pipe", count: 2 },
  { chip: "All jobs", count: 7 },
];

test("filter chips filter the job cards", async ({ page }) => {
  await page.goto("/work", { timeout: 60_000 });

  const cards = page.locator("article");
  await expect(cards).toHaveCount(7, { timeout: 30_000 });

  for (const { chip, count } of CATEGORY_COUNTS) {
    const button = page.getByRole("button", { name: chip, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(cards).toHaveCount(count);

    // Every visible card belongs to the selected category.
    if (chip !== "All jobs") {
      for (let i = 0; i < count; i++) {
        await expect(cards.nth(i)).toContainText(`JOB — ${chip.toUpperCase()}`);
      }
    }
  }
});

test("every video on /work has a poster", async ({ page }) => {
  await page.goto("/work", { timeout: 60_000 });

  // 2 job-card videos (All filter) + 8 field-wall videos. The pending
  // self-hosted TikTok tiles (/media/tiktok-clip-N.mp4) may add more.
  const videos = page.locator("video");
  await expect
    .poll(async () => videos.count(), { timeout: 30_000 })
    .toBeGreaterThanOrEqual(10);

  const entries = await videos.evaluateAll((els) =>
    els.map((el) => ({
      src: el.getAttribute("src") ?? "",
      poster: el.getAttribute("poster") ?? "",
    })),
  );
  const core = entries.filter((e) => !e.src.includes("/media/tiktok-clip-"));
  expect(core).toHaveLength(10);
  for (const entry of core) {
    expect(entry.poster, `${entry.src} is missing its poster`).toMatch(
      /^\/media\/.+\.jpg$/,
    );
  }
});

test("TikTok row mounts lazily without breaking layout", async ({ page }) => {
  await page.goto("/work", { timeout: 60_000 });

  // Scroll the TikTok wall toward the viewport; the IntersectionObserver
  // (or the 4-second timer) mounts the three tiles.
  await page.locator("h2", { hasText: "watch the" }).scrollIntoViewIfNeeded();

  // The page ships three TikTok player iframes, mounted lazily by an
  // IntersectionObserver or a 4-second timer. What the player renders inside
  // the frame (and whether TikTok serves content to a headless browser at
  // all) is third-party behavior we don't own. Assert only our contract:
  // three player frames mount, each one a portrait box with real size,
  // inside its own plate, without breaking the page.
  const tiles = page.locator('.tt-wall iframe[src*="tiktok.com/player/"]');
  await expect(tiles).toHaveCount(3, { timeout: 20_000 });

  const boxes = await tiles.evaluateAll((frames) =>
    frames.map((frame) => {
      const tile = frame.getBoundingClientRect();
      const plate = frame.closest(".tt-plate")?.getBoundingClientRect();
      return {
        width: tile.width,
        height: tile.height,
        plateWidth: plate?.width ?? 0,
      };
    }),
  );
  for (const box of boxes) {
    expect(box.width).toBeGreaterThan(200);
    expect(box.height).toBeGreaterThan(box.width); // portrait tile
    expect(box.plateWidth).toBeGreaterThanOrEqual(box.width);
  }

  // The page never scrolls horizontally once the tiles are in.
  const overflowPx = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflowPx).toBeLessThanOrEqual(1);
});

test("on a 320px phone the TikTok player gets the plate's width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/work", { timeout: 60_000 });
  await page.locator("h2", { hasText: "watch the" }).scrollIntoViewIfNeeded();

  const player = page.locator('.tt-wall iframe[src*="tiktok.com/player/"]');
  await expect(player).toHaveCount(3, { timeout: 20_000 });

  // The plate trims its side padding from 16px to 8px here. Padding set inline
  // would beat that rule without any error, so measure what is left.
  const gap = await player.first().evaluate((frame) => {
    const plate = frame.closest(".tt-plate")?.getBoundingClientRect();
    return frame.getBoundingClientRect().left - (plate?.left ?? 0);
  });
  expect(gap).toBeLessThanOrEqual(10);

  const overflowPx = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflowPx).toBeLessThanOrEqual(1);
});
