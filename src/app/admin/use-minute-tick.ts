"use client";

import { useEffect, useState } from "react";

/** Re-render once a minute so running totals and the day move on by
 * themselves. */
export function useMinuteTick(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}
