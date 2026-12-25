"use client";

import { useId, useState } from "react";

/** The note under a box about text that was not taken. `tell` is called at each
 * change, with "" once all of it is. `note` goes by the box, and `describedBy`
 * on it, for whoever comes back to the box later. */
export function useLeftOut() {
  const id = useId();
  const [{ said, times }, setTold] = useState({ said: "", times: 0 });
  return {
    describedBy: said ? id : undefined,
    tell: (said: string) => setTold((now) => ({ said, times: now.times + 1 })),
    note: (
      <p
        id={id}
        className={said ? "admin-note" : "admin-sr-only"}
        role="status"
      >
        {/* The same words again are read out only if they are new to the page. */}
        {said ? <span key={times}>{said}</span> : null}
      </p>
    ),
  };
}
