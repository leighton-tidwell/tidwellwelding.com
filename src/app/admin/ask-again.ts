"use client";

import { useEffect, useState } from "react";

/** An open page isn't told when only the time moves on, so it asks this often. */
const ASK_EVERY = 60_000;

/** Whether to ask now. It is false for one moment every minute: a query that is left
 * out then and comes back is what makes the server look again. */
export function useAsking(): boolean {
  const [asking, setAsking] = useState(true);
  useEffect(() => {
    if (!asking) {
      setAsking(true);
      return;
    }
    const timer = setTimeout(() => setAsking(false), ASK_EVERY);
    return () => clearTimeout(timer);
  }, [asking]);
  return asking;
}

/** The last answer, kept on the page until the next one is there. */
export function useKept<T>(answer: T | undefined): T | undefined {
  const [last, setLast] = useState(answer);
  if (answer !== undefined && answer !== last) setLast(answer);
  return answer === undefined ? last : answer;
}
