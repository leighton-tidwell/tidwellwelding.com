import { describeAsShown, isLoading, isShown } from "./keep-entry";

type Listener = (event: PopStateEvent) => void;

let listener: Listener | null = null;
let telling = false;

/** Next.js would fetch the page of an entry that somebody left before another
 * page was loaded or opened. When that fails, it opens the address in an entry
 * that is nobody's, and a search in it would pass for a link. So the search
 * waits in the entry for its owner: `use-screens.ts` puts it back. It also waits
 * while nobody listens, because it is not known yet who is signed in. */
function beforeNext() {
  const { state } = window.history;
  if (state?.adminViewer === undefined || (isShown() && listener)) return;
  const entry = { ...state };
  const address = new URL(window.location.href);
  const search = address.searchParams.get("q");
  if (search !== null) entry.adminSearch = search;
  address.searchParams.delete("q");
  // Without this, Next.js takes the entry for the page it is starting on, and
  // describes that page in it. Then there is nothing to fetch.
  if (isLoading()) delete entry.__NA;
  try {
    window.history.replaceState(entry, "", address);
  } catch {
    // Safari refuses many writes in a row. The entry still says whose it is.
  }
}

// Browsers call a window's popstate listeners in the order they were added. Only
// some let one for the capture phase go first, so that can't be relied on. So
// this one is added as the module loads, which `src/instrumentation-client.ts`
// makes happen before Next.js starts its router and adds its own.
if (typeof window !== "undefined") {
  // A Back from before this ran. Next.js finds it the same way.
  const { activation, currentEntry } = window.navigation ?? {};
  if (activation?.entry && activation.entry.key !== currentEntry?.key) {
    beforeNext();
  }
  window.addEventListener("popstate", (event) => {
    if (telling) return;
    beforeNext();
    try {
      listener?.(event);
    } finally {
      // Also when Safari refused what the listener wrote. After the listener, so
      // that the last write Safari allows takes a search out. `cancelBubble` is
      // true once the listener has stopped the event.
      const described = describeAsShown();
      if (described && !event.cancelBubble) {
        // The browser's own event still has the old description.
        event.stopImmediatePropagation();
        telling = true;
        const state = described;
        window.dispatchEvent(new PopStateEvent("popstate", { state }));
        telling = false;
      }
    }
  });
}

/** Hears of Back and Forward before Next's router does, so it can stop the
 * event from reaching it. One at a time. Returns what stops it. */
export function listenFirst(next: Listener) {
  listener = next;
  return () => {
    if (listener === next) listener = null;
  };
}
