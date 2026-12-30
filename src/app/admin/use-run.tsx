"use client";

import { useRef, useState } from "react";
import type { PasswordRefused } from "../../../convex/accounts";
import { failureText } from "./failure-text";
import { isRefused, refusedText } from "./own-password";
import { trackSave } from "./unsaved-changes";

/** Runs an async call, one at a time, keeping what came of it for display.
 * True when it worked. A second press lands before React has drawn the button
 * as busy, so a ref is what stops it. A password the server didn't take is in
 * `refused`, for its own box, and not in `feedback`. */
export function useRun() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refused, setRefused] = useState("");
  const [note, setNote] = useState("");
  const run = async <T,>(
    fn: () => Promise<T | PasswordRefused>,
    done: string | ((result: T) => string),
    doing = "Saving…",
    failed?: string,
  ) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError("");
    setRefused("");
    setNote(doing);
    try {
      const result = await trackSave(async () => {
        const answer = await fn();
        if (!isRefused(answer)) return answer;
        setRefused(refusedText(answer));
        // How trackSave knows that nothing was saved.
        return false;
      });
      if (result === false) {
        setNote("");
        return false;
      }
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
      <p className={note ? "admin-note" : "admin-sr-only"} role="status">
        {note}
      </p>
    </>
  );
  return {
    run,
    busy,
    error,
    refused,
    note,
    feedback,
    clear: () => {
      setNote("");
      setError("");
      setRefused("");
    },
  };
}
