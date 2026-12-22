"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { hasUnsaved, leaveSafely } from "./unsaved-changes";

export type Screen = { name: string; id?: string; week?: number };

/** What this keeps in each history entry. `adminAt` counts the entries up from
 * the first, so it can tell how far a Back or Forward went. */
type Entry = { adminView?: unknown; adminViewer?: string; adminAt?: number };

/** An entry without a count is the page from before the console was opened. */
const placeOf = (state: Entry | null) => state?.adminAt ?? -1;

export const sameScreen = (a: Screen | null, b: Screen) =>
  a !== null && a.name === b.name && a.id === b.id && a.week === b.week;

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
    (state: Entry | null): View | null =>
      state?.adminViewer === viewer
        ? ((state.adminView as View | undefined) ?? null)
        : null,
    [viewer],
  );
  const [{ view, moved }, setScreen] = useState<{
    view: View | null;
    moved: boolean;
  }>(() => ({ view: saved(window.history.state), moved: false }));
  const shown = useRef<View | null>(view);
  /** The history entry of the screen on show. While the question below is
   * open, the browser may be at another one. */
  const place = useRef(0);

  useEffect(() => {
    const state: Entry | null = window.history.state;
    if (state?.adminAt === undefined) {
      window.history.replaceState({ ...state, adminAt: 0 }, "");
    }
    place.current = placeOf(window.history.state);
  }, []);

  const show = useCallback((next: View | null, at: number) => {
    shown.current = next;
    place.current = at;
    setScreen({ view: next, moved: true });
  }, []);

  const go = useCallback(
    (next: View) => {
      if (sameScreen(shown.current, next)) return;
      leaveSafely(() => {
        const at = place.current + 1;
        // Next's router adds its own state to this entry, which is what stops
        // it from reloading the page on Back.
        window.history.pushState(
          { adminView: next, adminViewer: viewer, adminAt: at },
          "",
        );
        show(next, at);
      });
    },
    [show, viewer],
  );

  useEffect(() => {
    // Set once they agreed to lose the edits: the next move is that answer.
    let agreed = false;
    const onPop = (event: PopStateEvent) => {
      const at = placeOf(event.state);
      // They stayed, and the browser is back at the screen it never left.
      if (at === place.current) return;
      if (agreed || !hasUnsaved()) {
        agreed = false;
        show(saved(event.state), at);
        return;
      }
      // The browser has already moved, but the screen stays while it asks. So
      // Next's router must not hear of it yet: it could swap the page.
      event.stopImmediatePropagation();
      leaveSafely(
        () => {
          agreed = true;
          window.dispatchEvent(
            new PopStateEvent("popstate", { state: window.history.state }),
          );
        },
        {
          // Moving back, not adding an entry, keeps the ones around it.
          stay: () => {
            const away = place.current - placeOf(window.history.state);
            if (away !== 0) window.history.go(away);
          },
        },
      );
    };
    // On the way down, so it runs before Next's own listener.
    window.addEventListener("popstate", onPop, true);
    return () => window.removeEventListener("popstate", onPop, true);
  }, [show, saved]);

  return { view, moved, go };
}
