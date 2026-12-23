"use client";

import { useEffect, useState } from "react";

/** True once `busy` has lasted two seconds, so a quick save shows no notice. */
export function useSlow(busy: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const id = setTimeout(() => setSlow(true), 2_000);
    return () => {
      clearTimeout(id);
      setSlow(false);
    };
  }, [busy]);
  return slow;
}
