"use client";

import { useRef, useState } from "react";
import { changedSince, sameForm, useUnsavedChanges } from "./unsaved-changes";

/**
 * The text boxes and ticks of a form over what is stored. Each shows the stored
 * value until somebody changes it, so a save from another screen shows here,
 * and `save` sends only the changed ones, so it can't put back what somebody
 * else has changed since. `id` is as in `useUnsavedChanges`.
 */
export function useBoxes<T extends Record<string, string | boolean>>(
  stored: T,
  id?: symbol,
) {
  const [edits, setEdits] = useState<Partial<T>>({});
  const newest = useRef(edits);
  const keep = (next: Partial<T>) => {
    newest.current = next;
    setEdits(next);
  };
  const form: T = { ...stored, ...edits };
  const { sending, markEdited, sendEdits, leaveForm } = useUnsavedChanges({
    id,
    same: sameForm(form, stored),
  });

  const set = <K extends keyof T>(box: K, value: T[K]) => {
    const { [box]: _, ...rest } = newest.current;
    // Changed back to what is stored, it is no edit. While a save runs, though,
    // what is stored is about to change.
    keep(
      value === stored[box] && !sending
        ? (rest as Partial<T>)
        : { ...newest.current, [box]: value },
    );
    markEdited();
  };

  /** Whether it saved everything: not what was typed while it ran. */
  const save = async (send: (edits: Partial<T>) => Promise<unknown>) => {
    const sent = newest.current;
    await sendEdits(() => send(sent));
    keep(changedSince(newest.current, sent) as Partial<T>);
    return Object.keys(newest.current).length === 0;
  };

  return { form, edits, set, save, leaveForm };
}

/** For a form that stays open after a save, because of what was typed in it
 * while that ran. */
export const SAVED_BEFORE =
  "Saved, but not what you typed after that. Save again to keep it.";
