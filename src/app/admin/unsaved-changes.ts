"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

/** The forms on screen that hold edits. The nav, the Back button and Sign out
 * all have to ask, so it is kept here rather than passed through every screen.
 * It is a set because a customer's page shows two such forms at once. */
const unsaved = new Set<symbol>();

/** Asks before edits are thrown away. True when it is fine to leave. With a
 * form, only that one is about to close, so only its edits count. */
export function mayLeave(only?: symbol): boolean {
  return (
    (only ? !unsaved.has(only) : unsaved.size === 0) ||
    window.confirm("Your changes are not saved. Leave without saving them?")
  );
}

/** Punches still on their way to the server. They go on after their screen
 * closes, so they are counted here and not tied to a component. Changing
 * screens loses nothing; signing out or closing the tab does. */
let punchesPending = 0;
const punchWatchers = new Set<() => void>();

function countPunch(change: 1 | -1) {
  punchesPending += change;
  for (const changed of punchWatchers) changed();
}

/** Whether a punch is being saved, also one tapped before leaving the screen. */
export function usePunchPending(): boolean {
  return useSyncExternalStore(
    (changed) => {
      punchWatchers.add(changed);
      return () => punchWatchers.delete(changed);
    },
    () => punchesPending > 0,
    () => false,
  );
}

/** Locations being added to punches already saved. Only Sign out can lose one
 * the person would want kept: it ends the session that sends it. */
let locationsPending = 0;

/** Runs the adding of a location. A punch counts without one, so a failure
 * stays quiet: the shift already says that no location came. */
export async function trackLocation(add: () => Promise<unknown>) {
  locationsPending += 1;
  try {
    await add();
  } catch {
    // Nothing to do: see above.
  } finally {
    locationsPending -= 1;
  }
}

const holdTab = (event: BeforeUnloadEvent) => event.preventDefault();

/** Runs a punch, and has Sign out and closing the tab ask until it is done. */
export async function trackPunch(punch: () => Promise<unknown>) {
  countPunch(1);
  window.addEventListener("beforeunload", holdTab);
  try {
    await punch();
  } finally {
    countPunch(-1);
    if (punchesPending === 0) {
      window.removeEventListener("beforeunload", holdTab);
    }
  }
}

/** Asks before signing out loses a punch or edits. True when it is fine. */
export function maySignOut(): boolean {
  const losing =
    punchesPending > 0
      ? "Your time clock change is still being saved. If you sign out now, it may be lost. Sign out anyway?"
      : locationsPending > 0
        ? "Your time is saved, but your location is still being added. Sign out without it?"
        : null;
  return (losing === null || window.confirm(losing)) && mayLeave();
}

/**
 * Tracks whether a form matches what is stored. Call `markEdited` on every
 * change. `startSave` goes before the request and returns what to call once it
 * worked: if something was typed while it ran, the form stays unsaved. A form
 * that can close on its own passes an `id`, so `mayLeave` can ask about it.
 */
export function useUnsavedChanges(id?: symbol) {
  const [saved, setSaved] = useState(true);
  const edits = useRef(0);
  const [form] = useState(() => id ?? Symbol("form"));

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
