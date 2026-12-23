type Listener = (event: PopStateEvent) => void;

let listener: Listener | null = null;

// Browsers call a window's popstate listeners in the order they were added. Only
// some let one for the capture phase go first, so that can't be relied on. So
// this one is added as the module
// loads, which `src/instrumentation-client.ts` makes happen before Next.js
// starts its router and adds its own.
if (typeof window !== "undefined") {
  window.addEventListener("popstate", (event) => listener?.(event));
}

/** Hears of Back and Forward before Next's router does, so it can stop the
 * event from reaching it. One at a time. Returns what stops it. */
export function listenFirst(next: Listener) {
  listener = next;
  return () => {
    if (listener === next) listener = null;
  };
}
