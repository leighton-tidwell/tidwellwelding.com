"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { failureText } from "./failure-text";
import { signOutWaits, trackSave } from "./unsaved-changes";

/**
 * Runs what a button does, one at a time, and holds its failure for the screen
 * to show. A second click lands before React has drawn the button as disabled,
 * so `busy` alone lets a double click make two invoices. The ref does not.
 */
export function useWork() {
  const running = useRef(false);
  const [doing, setDoing] = useState<string | null>(null);
  const [error, setError] = useState("");
  /** The latest failure at once, for code that goes on before `error` is drawn. */
  const failure = useRef("");
  const [failed, setFailed] = useState("");

  /** Resolves true when the work was done, false when it failed or another
   * piece of work was still going. `fallback` is shown for a fault the server
   * did not word for people. `name` is of the button, for `buttonState`. */
  const run = useCallback(
    async (work: () => Promise<unknown>, fallback: string, name = "") => {
      if (running.current) return false;
      // Not from a click, as the question covers the page: a form can send
      // itself once a picked file has been read.
      if (signOutWaits()) {
        failure.current = fallback;
        setError(fallback);
        return false;
      }
      running.current = true;
      setDoing(name);
      setError("");
      try {
        // Also what comes after a form's save, such as making an invoice of it.
        await trackSave(async () => {
          await work();
        });
        return true;
      } catch (err) {
        failure.current = failureText(err, fallback);
        setError(failure.current);
        setFailed(name);
        return false;
      } finally {
        running.current = false;
        setDoing(null);
      }
    },
    [],
  );

  return {
    busy: doing !== null,
    doing,
    error,
    failure,
    /** The name of the button that `error` is about. */
    failed: error ? failed : null,
    setError,
    run,
  };
}

/** Why a save failed is old news once nothing is left to save, such as after
 * Undo remove. An error that comes later than that stays. */
export function useClearedOnceSaved(
  saved: boolean,
  setError: (error: string) => void,
) {
  useEffect(() => {
    if (saved) setError("");
  }, [saved, setError]);
}

/** For one of several buttons that wait for each other: only the one that was
 * pressed is busy, and the others can't be used meanwhile. */
export const buttonState = (
  name: string,
  { doing, working }: { doing: string | null; working: boolean },
) => ({
  ariaBusy: doing === name,
  ariaDisabled: working && doing !== name,
});
