const TREE = "__PRIVATE_NEXTJS_INTERNALS_TREE";

/** The page Next.js shows, and how it describes that page. */
let shows: { pathname: string; tree: unknown } | null = null;
let rewrite: History["replaceState"] | null = null;

/** Next.js writes its own state into the entry it is on. After it fetched a
 * page anew on Back, that write drops what `use-screens.ts` keeps there: whose
 * entry it is. Someone else's search would then pass for a link that was
 * opened. So its writes get that back, and leave the address alone on the same
 * page: a late one could bring back a search that has been taken out since.
 * Each brings a tree of its own; ours pass on the entry's.
 *
 * `src/instrumentation-client.ts` loads this before Next.js starts, so Next.js
 * takes these for the browser's own. */
if (typeof window !== "undefined") {
  const { history } = window;
  const pushState = history.pushState.bind(history);
  const replaceState = history.replaceState.bind(history);
  rewrite = replaceState;
  /** Where Next.js goes with this write, or null when it isn't its own. */
  const byNext: (...write: Parameters<History["pushState"]>) => string | null =
    (data, _, url) => {
      if (!data?.__NA || data[TREE] === history.state?.[TREE]) return null;
      const { href } = window.location;
      const { pathname } = new URL(url ?? href, href);
      shows = { pathname, tree: data[TREE] };
      return pathname;
    };
  history.pushState = (...write) => {
    byNext(...write);
    pushState(...write);
  };
  history.replaceState = (data, unused, url) => {
    const now = history.state;
    if (
      byNext(data, unused, url) !== window.location.pathname ||
      now?.adminViewer === undefined
    ) {
      return replaceState(data, unused, url);
    }
    replaceState({ ...now, ...data }, unused);
  };
}

/** Whether Next.js already shows the page that the address names. */
export const isShown = () => shows?.pathname === window.location.pathname;

/** Whether Next.js has yet to start, on the page that the address names. */
export function isLoading() {
  const loaded = window.navigation?.activation?.entry?.url;
  return (
    !shows && !!loaded && new URL(loaded).pathname === window.location.pathname
  );
}

/** An entry from before a reload describes the page as it was loaded then, so
 * Next.js would fetch it anew on Back, and open the address when that fails.
 * The console is one page, so its entries get the description of the one on
 * show, and there is nothing to fetch. Returns the entry when it needed that. */
export function describeAsShown() {
  const { state } = window.history;
  if (
    state?.adminViewer === undefined ||
    !shows ||
    !isShown() ||
    JSON.stringify(state[TREE]) === JSON.stringify(shows.tree)
  ) {
    return null;
  }
  const described = { ...state, __NA: true, [TREE]: shows.tree };
  try {
    rewrite?.(described, "");
  } catch {
    // Safari refuses many writes in a row. Next.js goes by the event anyway.
  }
  return described;
}
