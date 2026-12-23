import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { TIKTOK_URL } from "@/lib/business";
import TikTokEmbeds from "./tiktok-embeds";

// The shared setup (tests/setup/ui.ts) stubs IntersectionObserver with one
// that never reports an intersection, so the tiles mount through the
// component's 4-second idle fallback.
beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mountTiles() {
  const view = render(<TikTokEmbeds />);
  act(() => {
    vi.advanceTimersByTime(4000);
  });
  return view;
}

describe("TikTok tiles on /work", () => {
  test("each tile frames TikTok's player directly", () => {
    const { container } = mountTiles();

    const sources = [...container.querySelectorAll("iframe")].map((frame) =>
      frame.getAttribute("src"),
    );
    expect(sources).toHaveLength(3);
    for (const src of sources) {
      expect(src).toMatch(/^https:\/\/www\.tiktok\.com\/player\/v1\/\d+\?/);
    }
  });

  test("no TikTok script is loaded into our own page", () => {
    // embed.js is the loader that broke: it pulls a second file from a CDN
    // path that returns 404, and it runs third-party code in our origin.
    mountTiles();

    expect(document.querySelector('script[src*="tiktok.com"]')).toBeNull();
  });

  test("the player frame cannot navigate or replace our page", () => {
    const { container } = mountTiles();

    const frames = [...container.querySelectorAll("iframe")];
    expect(frames).toHaveLength(3);
    for (const frame of frames) {
      // The exact list, so any added permission has to be a deliberate edit
      // here too. No allow-top-navigation* and no allow-forms.
      const granted = (frame.getAttribute("sandbox") ?? "").split(" ").sort();
      expect(granted).toEqual([
        "allow-popups",
        "allow-popups-to-escape-sandbox",
        "allow-presentation",
        "allow-same-origin",
        "allow-scripts",
      ]);
      expect(frame.getAttribute("allow")).toBe(
        "encrypted-media; fullscreen; picture-in-picture",
      );
      expect(frame.getAttribute("referrerpolicy")).toBe(
        "strict-origin-when-cross-origin",
      );
    }
  });

  test("each tile names its video and keeps a plain link to the post", () => {
    const { container } = mountTiles();

    const frames = [...container.querySelectorAll("iframe")];
    const links = [...container.querySelectorAll("a")];
    expect(links).toHaveLength(frames.length);
    frames.forEach((frame, index) => {
      const id = frame.getAttribute("src")?.match(/player\/v1\/(\d+)/)?.[1];
      expect(frame.getAttribute("title")).toMatch(/TikTok video$/);
      expect(links[index]?.getAttribute("href")).toBe(
        `${TIKTOK_URL}/video/${id}`,
      );
      expect(links[index]).toHaveAccessibleName(/\(opens a new tab\)$/);
    });
  });
});
