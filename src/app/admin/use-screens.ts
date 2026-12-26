"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { listenFirst } from "@/lib/first-popstate";
import { recheckQuestions } from "./ask";
import { hrefOf, isList, type View, viewIn } from "./links";
import { hasUnsaved, leaveSafely } from "./unsaved-changes";

/** What this keeps in each history entry. `adminAt` counts the entries up from
 * the first, so it can tell how far a Back or Forward went. `adminLists` is
 * how each list was last left, which the way back to it still needs after a
 * reload. `adminSearch` is what `first-popstate.ts` took out of the address
 * until its owner's console is on screen. */
type Entry = {
  adminViewer?: string;
  adminAt?: number;
  adminLists?: Lists;
  adminSearch?: string;
};

/** The lists as last left, with what they were searched and filtered by. */
export type Lists = Partial<Record<View["name"], View>>;

/** Safari refuses more than 100 address changes in ten seconds, which a held
 * Backspace makes. Past half of that, the address waits for a pause. */
const TYPED_MAX = 50;
const TYPED_WITHIN_MS = 10_000;
const PAUSE_MS = 300;

/** An entry without a count is the page from before the console was opened. */
const placeOf = (state: Entry | null) => state?.adminAt ?? -1;

export const sameScreen = (a: View | null, b: View) =>
  a !== null && hrefOf(a) === hrefOf(b);

/** How this person last left each list, before a reload. */
export const listsBefore = (viewer: string): Lists => {
  const state: Entry | null = window.history.state;
  return state?.adminViewer === viewer ? (state.adminLists ?? {}) : {};
};

/** Whether someone else made this entry: anyone at all, while nobody is signed
 * in. Nobody made a link that was opened. A link never has a search that waits,
 * so an entry with one but without an owner is not a link. */
const isOthers = (viewer?: string) => {
  const state: Entry | null = window.history.state;
  if (state?.adminViewer === undefined) return state?.adminSearch !== undefined;
  return state.adminViewer !== viewer;
};

/** What the address of this entry asks for, with its owner's search in it. */
const searchNow = () => {
  const asks = new URLSearchParams(window.location.search);
  const state: Entry | null = window.history.state;
  if (state?.adminSearch !== undefined) asks.set("q", state.adminSearch);
  return asks.toString();
};

/** Takes what was searched for out of the address and the history entry, for
 * whoever sits down at this tab next. */
export function forgetSearches() {
  const {
    adminLists: _,
    adminSearch: __,
    ...state
  } = window.history.state ?? {};
  const address = new URL(window.location.href);
  address.searchParams.delete("q");
  window.history.replaceState(state, "", address);
}

/** The same while no console is on screen to do it: from the moment nobody is
 * signed in until the next person's console opens. A reload by someone signed
 * in is not that, so it keeps their searches. */
export function useForgetBetweenPeople(ready: boolean, signedIn: boolean) {
  const nobodyWas = useRef(false);
  // Before the console's own effects, so its listener takes over from this one.
  useLayoutEffect(() => {
    if (!ready) return;
    if (!signedIn) {
      nobodyWas.current = true;
      if (isOthers()) forgetSearches();
    }
    if (!nobodyWas.current) return;
    return listenFirst(() => {
      if (isOthers()) forgetSearches();
    });
  }, [ready, signedIn]);
}

/** Those with this view in its place, when it is a list. */
export const withList = (lists: Lists, view: View | null): Lists =>
  view && isList(view) && !sameScreen(lists[view.name] ?? null, view)
    ? { ...lists, [view.name]: view }
    : lists;

/**
 * Which screen the console shows, with each one in the address and in the
 * browser's history. The console is a single page, so without this the
 * browser's Back button leaves for the public site and takes unsaved work with
 * it, and no screen could be sent to somebody as a link.
 *
 * `view` is null when the address names no screen: the console then opens on
 * its own first choice, and `settle` puts that in the address. Each history
 * entry carries the `viewer` who made it, so the next person to sign in on this
 * tab never lands on, or goes Back to, someone else's screen. An entry nobody
 * made is a link that was opened. `moved` is true once the person has gone
 * from one screen to another. `go` belongs to the screen it was given to: once
 * they have left that one, it does nothing, so a save that ends late can't pull
 * them away from what they do now.
 *
 * An address can name anything, so the caller checks `view` before it shows
 * it. nuqs reads and writes the address, but not through its hooks: they write
 * history entries of their own, without the count that tells Back from Forward.
 * Reads `window`: render it in the browser only.
 */
export function useScreens(viewer: string) {
  const asked = useCallback(
    () => (isOthers(viewer) ? null : viewIn(searchNow())),
    [viewer],
  );
  const [{ view, moved, visit }, setScreen] = useState<{
    view: View | null;
    moved: boolean;
    visit: number;
  }>(() => ({ view: asked(), moved: false, visit: 0 }));
  /** Counts the screens gone to. Null once signed out. */
  const visitNow = useRef<number | null>(null);
  useLayoutEffect(() => {
    visitNow.current = visit;
    return () => {
      visitNow.current = null;
    };
  }, [visit]);
  const shown = useRef<View | null>(view);
  /** The history entry of the screen on show. While the question below is
   * open, the browser may be at another one. */
  const place = useRef(0);

  /** A write of the address that waits for a pause in the typing. */
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** When the address last followed the typing. */
  const typed = useRef<number[]>([]);

  /** Puts the screen on show in its own entry. */
  const write = useCallback(() => {
    clearTimeout(waiting.current);
    waiting.current = undefined;
    // While Back is being asked about, the browser is at another entry.
    if (!shown.current || placeOf(window.history.state) !== place.current) {
      return;
    }
    window.history.replaceState(
      {
        ...window.history.state,
        adminViewer: viewer,
        adminSearch: undefined,
      },
      "",
      hrefOf(shown.current),
    );
  }, [viewer]);

  useEffect(() => {
    if (isOthers(viewer)) forgetSearches();
    const state: Entry | null = window.history.state;
    const at = state?.adminAt ?? 0;
    // Marked as theirs from here on, also when it was a link they were sent.
    // What the link had that its screen does not use goes from the address.
    window.history.replaceState(
      {
        ...state,
        adminViewer: viewer,
        adminAt: at,
        adminLists: listsBefore(viewer),
        adminSearch: undefined,
      },
      "",
      shown.current ? hrefOf(shown.current) : undefined,
    );
    place.current = at;
    return () => clearTimeout(waiting.current);
  }, [viewer]);

  const show = useCallback((next: View | null, at: number) => {
    shown.current = next;
    place.current = at;
    setScreen((now) => ({ view: next, moved: true, visit: now.visit + 1 }));
  }, []);

  const go = useCallback(
    (next: View) => {
      if (visit !== visitNow.current) return;
      if (sameScreen(shown.current, next)) return;
      leaveSafely(() => {
        if (waiting.current !== undefined) write();
        const at = place.current + 1;
        const adminLists = withList(listsBefore(viewer), shown.current);
        // Next's router adds its own state to this entry, which is what stops
        // it from reloading the page on Back.
        window.history.pushState(
          { adminViewer: viewer, adminAt: at, adminLists },
          "",
          hrefOf(next),
        );
        show(next, at);
      });
    },
    [show, viewer, visit, write],
  );

  /** Corrects this entry without adding one: another filter on the same list,
   * or the screen that opened by itself. Nothing on screen is left by it. With
   * `typing`, a long burst is written once they pause. */
  const settle = useCallback(
    (next: View, { typing = false } = {}) => {
      shown.current = next;
      setScreen((now) => ({ ...now, view: next }));
      if (typing) {
        const now = Date.now();
        typed.current = typed.current.filter(
          (at) => at > now - TYPED_WITHIN_MS,
        );
        if (typed.current.length >= TYPED_MAX) {
          clearTimeout(waiting.current);
          waiting.current = setTimeout(write, PAUSE_MS);
          return;
        }
        typed.current.push(now);
      }
      write();
    },
    [write],
  );

  useEffect(() => {
    // Set once they agreed to lose the edits: the next move is that answer.
    let agreed = false;
    const onPop = (event: PopStateEvent) => {
      // Before anything else, because a question below can keep the browser
      // here.
      if (isOthers(viewer)) forgetSearches();
      const at = placeOf(event.state);
      // The browser is back at the screen it never left: they stayed, or went
      // Forward again by hand. Then there is nothing left to ask, and a later
      // Back asks anew.
      if (at === place.current) {
        agreed = false;
        recheckQuestions();
        return;
      }
      if (agreed || !hasUnsaved()) {
        agreed = false;
        // Drawn before Next hears of the move, because it reads the tab's name
        // out then.
        flushSync(() => show(asked(), at));
        if (window.history.state?.adminSearch !== undefined) write();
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
          stillLeaving: () => placeOf(window.history.state) !== place.current,
        },
      );
    };
    return listenFirst(onPop);
  }, [show, asked, viewer, write]);

  return { view, moved, go, settle };
}
