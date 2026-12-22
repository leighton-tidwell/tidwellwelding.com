"use client";

import { useCallback, useRef, useState } from "react";
import { failureText } from "./failure-text";

/**
 * Runs what a button does, one at a time, and holds its failure for the screen
 * to show. A second click lands before React has drawn the button as disabled,
 * so `busy` alone lets a double click make two invoices. The ref does not.
 */
export function useWork() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  /** Resolves true when the work was done, false when it failed or another
   * piece of work was still going. `fallback` is shown for a fault the server
   * did not word for people. */
  const run = useCallback(
    async (work: () => Promise<unknown>, fallback: string) => {
      if (running.current) return false;
      running.current = true;
      setBusy(true);
      setError("");
      try {
        await work();
        return true;
      } catch (err) {
        setError(failureText(err, fallback));
        return false;
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [],
  );

  return { busy, error, setError, run };
}
