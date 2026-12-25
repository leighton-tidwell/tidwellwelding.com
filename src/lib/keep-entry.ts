const TREE = "__PRIVATE_NEXTJS_INTERNALS_TREE";

/** Next.js writes its own state into the entry it is on. After a reload it
 * fetches the page anew on Back, and that write drops what `use-screens.ts`
 * keeps there: whose entry it is. Someone else's search would then pass for a
 * link that was opened. So its writes get that back, and leave the address
 * alone on the same page: a late one could bring back a search that has been
 * taken out since. Each brings a tree of its own; ours pass on the entry's.
 *
 * `src/instrumentation-client.ts` loads this before Next.js starts, so Next.js
 * takes this for the browser's own. */
if (typeof window !== "undefined") {
  const replaceState = window.history.replaceState.bind(window.history);
  window.history.replaceState = (data, unused, url) => {
    const now = window.history.state;
    const byNext = data?.__NA && data[TREE] !== now?.[TREE];
    const { pathname, href } = window.location;
    if (
      !byNext ||
      now?.adminViewer === undefined ||
      new URL(url ?? href, href).pathname !== pathname
    ) {
      return replaceState(data, unused, url);
    }
    replaceState({ ...now, ...data }, unused);
  };
}
