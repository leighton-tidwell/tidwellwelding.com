"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { hasUnsaved, leaveSafely } from "./unsaved-changes";

type Screen = { name: string; id?: string };

/**
 * Which screen the console shows, with each one in the browser's history. The
 * console is a single page, so without this the browser's Back button leaves
 * for the public site and takes unsaved work with it.
 *
 * `view` is null until a screen is picked: the console then opens on its own
 * first choice. The browser keeps an entry's state through a reload, so a
 * refresh returns to the same screen. Each entry carries the `viewer` who made
 * it, so the next person to sign in on this tab never lands on, or goes Back
 * to, someone else's screen. `moved` is true once the person has gone from one
 * screen to another.
 *
 * The saved screen can be out of date (an older release, a changed role), so
 * the caller checks `view` before it shows it. Reads `window`: render it in
 * the browser only.
 */
export function useScreens<View extends Screen>(viewer: string) {
  const saved = useCallback(
    (state: { adminView?: View; adminViewer?: string } | null): View | null =>
      state?.adminViewer === viewer ? (state.adminView ?? null) : null,
    [viewer],
  );
  const [{ view, moved }, setScreen] = useState<{
    view: View | null;
    moved: boolean;
  }>(() => ({ view: saved(window.history.state), moved: false }));
  const shown = useRef<View | null>(view);

  const show = useCallback((next: View | null) => {
    shown.current = next;
    setScreen({ view: next, moved: true });
  }, []);

  const go = useCallback(
    (next: View) => {
      const now = shown.current;
      if (now?.name === next.name && now.id === next.id) return;
      leaveSafely(() => {
        // Next's router adds its own state to this entry, which is what stops
        // it from reloading the page on Back.
        window.history.pushState({ adminView: next, adminViewer: viewer }, "");
        show(next);
      });
    },
    [show, viewer],
  );

  useEffect(() => {
    // Set once they agreed to lose the edits: the next move is that answer.
    let agreed = false;
    const onPop = (event: PopStateEvent) => {
      if (agreed || !hasUnsaved()) {
        agreed = false;
        show(saved(event.state));
        return;
      }
      // The browser has already moved. Put the screen they are on back while
      // it asks, and go again if they agree.
      window.history.pushState(
        { adminView: shown.current, adminViewer: viewer },
        "",
      );
      leaveSafely(() => {
        agreed = true;
        window.history.back();
      });
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [show, saved, viewer]);

  return { view, moved, go };
}
