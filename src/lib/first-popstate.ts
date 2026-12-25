type Listener = (event: PopStateEvent) => void;

let listener: Listener | null = null;
let telling = false;

/** Next.js remembers the address it hears of on Back, and opens it anew when
 * its request for the page fails. By then that person may have signed out, and
 * their search would be back for the next one. So Next.js hears of an entry
 * that is somebody's without what was searched for. */
function tellWithoutSearch(event: PopStateEvent) {
  const { state } = window.history;
  const { href } = window.location;
  const address = new URL(href);
  if (state?.adminViewer === undefined || !address.searchParams.has("q")) {
    return;
  }
  address.searchParams.delete("q");
  window.history.replaceState(state, "", address);
  event.stopImmediatePropagation();
  telling = true;
  window.dispatchEvent(new PopStateEvent("popstate", { state: event.state }));
  telling = false;
  window.history.replaceState(window.history.state, "", href);
}

// Browsers call a window's popstate listeners in the order they were added. Only
// some let one for the capture phase go first, so that can't be relied on. So
// this one is added as the module
// loads, which `src/instrumentation-client.ts` makes happen before Next.js
// starts its router and adds its own.
if (typeof window !== "undefined") {
  window.addEventListener("popstate", (event) => {
    if (telling) return;
    listener?.(event);
    // True once the listener has stopped it.
    if (!event.cancelBubble) tellWithoutSearch(event);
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
