"use client";

import { useEffect, useState } from "react";

const PREFIX = "#link=";

/**
 * The code of the emailed sign-in link that opened this page, if any. It stays
 * in memory and leaves the address bar, so it is in no bookmark, copied address
 * or storage. Opening the link asks the server nothing. Signing in forgets the
 * code, so whoever signs in next in this tab doesn't use it.
 *
 * Waits for `ready`: Next.js follows a changed address only after its own first
 * effects, and only when the new state doesn't carry its `__NA` mark. Otherwise
 * it would put the old address back later.
 */
export function useSignInLink(
  ready: boolean,
  signedIn: boolean,
): {
  code?: string;
  /** How many links came while the page was already open. */
  later: number;
} {
  const [link, setLink] = useState<{ code?: string; later: number }>({
    later: 0,
  });
  if (signedIn && link.code) setLink({ later: link.later });

  useEffect(() => {
    if (!ready) return;
    const take = (event?: HashChangeEvent) => {
      const { hash, pathname, search } = window.location;
      if (!hash.startsWith(PREFIX)) return;
      const code = hash.slice(PREFIX.length);
      setLink(({ later }) => ({ code, later: event ? later + 1 : later }));
      const { __NA: _, ...state } = window.history.state ?? {};
      window.history.replaceState(state, "", pathname + search);
    };
    take();
    // A link opened in a tab that already shows this page loads nothing new.
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, [ready]);

  return link;
}
