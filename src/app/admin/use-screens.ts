"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { mayLeave } from "./unsaved-changes";

type Screen = { name: string; id?: string };

/**
 * Which screen the console shows, with each one in the browser's history. The
 * console is a single page, so without this the browser's Back button leaves
 * for the public site and takes unsaved work with it.
 *
 * `view` is null until a screen is picked: the console then opens on its own
 * first choice, also after a reload. `moved` is true once the person has gone
 * from one screen to another.
 */
export function useScreens<View extends Screen>() {
  const [{ view, moved }, setScreen] = useState<{
    view: View | null;
    moved: boolean;
  }>({ view: null, moved: false });
  const shown = useRef<View | null>(null);

  const show = useCallback((next: View | null) => {
    shown.current = next;
    setScreen({ view: next, moved: true });
  }, []);

  const go = useCallback(
    (next: View) => {
      const now = shown.current;
      if (now?.name === next.name && now.id === next.id) return;
      if (!mayLeave()) return;
      // Next's router adds its own state to this entry, which is what stops it
      // from reloading the page on Back.
      window.history.pushState({ adminView: next }, "");
      show(next);
    },
    [show],
  );

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      if (mayLeave()) {
        show(event.state?.adminView ?? null);
      } else {
        // The browser has already moved. Put the screen they stayed on back.
        window.history.pushState({ adminView: shown.current }, "");
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [show]);

  return { view, moved, go };
}
