"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** The forms on screen that hold edits. The nav, the Back button and Sign out
 * all have to ask, so it is kept here rather than passed through every screen.
 * It is a set because a customer's page shows two such forms at once. */
const unsaved = new Set<symbol>();

/** Asks before edits are thrown away. True when it is fine to leave. */
export function mayLeave(): boolean {
  return (
    unsaved.size === 0 ||
    window.confirm("Your changes are not saved. Leave without saving them?")
  );
}

/**
 * Tracks whether a form matches what is stored. Call `markEdited` on every
 * change. `startSave` goes before the request and returns what to call once it
 * worked: if something was typed while it ran, the form stays unsaved.
 */
export function useUnsavedChanges() {
  const [saved, setSaved] = useState(true);
  const edits = useRef(0);
  const [form] = useState(() => Symbol("form"));

  const markEdited = useCallback(() => {
    edits.current += 1;
    unsaved.add(form);
    setSaved(false);
  }, [form]);

  const startSave = useCallback(() => {
    const at = edits.current;
    return () => {
      if (edits.current !== at) return;
      unsaved.delete(form);
      setSaved(true);
    };
  }, [form]);

  useEffect(() => {
    const onUnload = (event: BeforeUnloadEvent) => {
      if (unsaved.has(form)) event.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      unsaved.delete(form);
    };
  }, [form]);

  return { saved, markEdited, startSave };
}
