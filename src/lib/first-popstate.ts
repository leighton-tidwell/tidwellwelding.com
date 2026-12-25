import { describeAsShown, isShown } from "./keep-entry";

type Listener = (event: PopStateEvent) => void;

let listener: Listener | null = null;
let telling = false;

/** Tells Next.js of this move in place of the browser's own event. */
function tell(event: PopStateEvent, state: unknown) {
  event.stopImmediatePropagation();
  telling = true;
  window.dispatchEvent(new PopStateEvent("popstate", { state }));
  telling = false;
}

/** Back from another page to somebody's entry can still make Next.js fetch. When
 * that fails, it opens the address it heard of, and that entry is nobody's. So
 * it hears of the address without what was searched for. */
function tellWithoutSearch(event: PopStateEvent) {
  const { state } = window.history;
  const { href } = window.location;
  const address = new URL(href);
  if (state?.adminViewer === undefined || !address.searchParams.has("q")) {
    return;
  }
  address.searchParams.delete("q");
  window.history.replaceState(state, "", address);
  tell(event, event.state);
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
    const described = describeAsShown();
    listener?.(event);
    // True once the listener has stopped it.
    if (event.cancelBubble) return;
    if (described) tell(event, window.history.state);
    else if (!isShown()) tellWithoutSearch(event);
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
