"use client";

import { type ReactNode, useRef, useState } from "react";
import { failureText } from "./failure-text";
import { trackSave } from "./unsaved-changes";

/** Runs an async call, one at a time, keeping what came of it for display.
 * True when it worked. A second press lands before React has drawn the button
 * as busy, so a ref is what stops it. */
export function useRun() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState<ReactNode>("");
  const run = async <T,>(
    fn: () => Promise<T>,
    done: string | ((result: T) => ReactNode),
    doing = "Saving…",
    failed?: string,
  ) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError("");
    setNote(doing);
    try {
      const result = await trackSave(fn);
      setNote(typeof done === "string" ? done : done(result));
      return true;
    } catch (err) {
      setNote("");
      setError(failureText(err, failed));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const feedback = (
    <>
      {error ? (
        <p className="admin-gate__error" role="alert">
          {error}
        </p>
      ) : null}
      {/* Always here, so a screen reader hears what appears in it. */}
      <div className={note ? "admin-note" : "admin-sr-only"} role="status">
        {note}
      </div>
    </>
  );
  return {
    run,
    busy,
    error,
    note,
    feedback,
    clear: () => {
      setNote("");
      setError("");
    },
  };
}
