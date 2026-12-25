import { describeAsShown, isShown } from "./keep-entry";

type Listener = (event: PopStateEvent) => void;

let listener: Listener | null = null;
let telling = false;

/** Back to somebody's searched list from another page, or before Next.js has
 * started, would make it fetch. When that fails, it opens the address in an
 * entry that is nobody's. So the page loads again without the search, which
 * waits in the entry for its owner: `use-screens.ts` puts it back. False when
 * there is no need, or when a load would cut off something still being saved:
 * then Next.js fetches the address without the search. */
function loadWithoutSearch() {
  const { state } = window.history;
  const address = new URL(window.location.href);
  const adminSearch = address.searchParams.get("q");
  if (isShown() || state?.adminViewer === undefined || adminSearch === null) {
    return false;
  }
  address.searchParams.delete("q");
  try {
    window.history.replaceState({ ...state, adminSearch }, "", address);
  } catch {
    // Safari refuses many writes in a row. The entry still says whose it is.
  }
  const asks = new Event("beforeunload", { cancelable: true });
  if (!window.dispatchEvent(asks)) return false;
  window.location.reload();
  return true;
}

// Browsers call a window's popstate listeners in the order they were added. Only
// some let one for the capture phase go first, so that can't be relied on. So
// this one is added as the module loads, which `src/instrumentation-client.ts`
// makes happen before Next.js starts its router and adds its own.
if (typeof window !== "undefined") {
  // A Back from before this ran. Next.js finds it the same way.
  const { activation, currentEntry } = window.navigation ?? {};
  if (activation?.entry && activation.entry.key !== currentEntry?.key) {
    loadWithoutSearch();
  }
  window.addEventListener("popstate", (event) => {
    if (telling) return;
    if (loadWithoutSearch()) {
      event.stopImmediatePropagation();
      return;
    }
    const described = describeAsShown();
    listener?.(event);
    // True once the listener has stopped it.
    if (!described || event.cancelBubble) return;
    // The browser's own event still has the old description.
    event.stopImmediatePropagation();
    telling = true;
    window.dispatchEvent(new PopStateEvent("popstate", { state: described }));
    telling = false;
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
