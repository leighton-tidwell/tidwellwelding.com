"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ask, dropQuestions, recheckQuestions } from "./ask";

/** The forms on screen that hold edits. The nav, the Back button and Sign out
 * all have to ask, so it is kept here rather than passed through every screen.
 * It is a set because a customer's page shows two such forms at once. */
const unsaved = new Set<symbol>();

/** Whether leaving now would lose edits. With a form, only that one is about to
 * close, so only its edits count. */
export function hasUnsaved(only?: symbol): boolean {
  return only ? unsaved.has(only) : unsaved.size > 0;
}

/** Runs `leave`, at once if no edits are lost by it, else after asking. */
export function leaveSafely(leave: () => void, only?: symbol) {
  if (!hasUnsaved(only)) {
    leave();
    return;
  }
  ask({
    text: "Your changes are not saved. Leave without saving them?",
    yes: "Leave without saving",
    no: "Keep editing",
    onYes: leave,
    holds: () => hasUnsaved(only),
  });
}

/** Stands for one person's time signed in on this tab. */
let session = Symbol("session");
export const currentSession = () => session;

/** Starts the next person clean: what the last one had on its way by now must
 * not switch off their punch buttons or question them. */
export function startSession() {
  session = Symbol("session");
  locationsPending = 0;
  countPunch(-punchesPending);
  dropQuestions();
}

const holdTab = (event: BeforeUnloadEvent) => event.preventDefault();

/** Punches still on their way to the server. They go on after their screen
 * closes, so they are counted here and not tied to a component. Changing
 * screens loses nothing; signing out or closing the tab does. */
let punchesPending = 0;
const punchWatchers = new Set<() => void>();

function countPunch(change: number) {
  punchesPending += change;
  if (punchesPending > 0) window.addEventListener("beforeunload", holdTab);
  else window.removeEventListener("beforeunload", holdTab);
  for (const changed of punchWatchers) changed();
  recheckQuestions();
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

/** Locations being added to punches already saved. Sign out asks about
 * these. Closing the tab asks only once one is being sent, and that question
 * comes from the Convex client. */
let locationsPending = 0;

/** Runs the adding of a location. A punch counts without one, so a failure
 * stays quiet: the shift already says that no location came.
 * `mine` is the session at the tap: a punch can be saved after the next person
 * has signed in, who must not be asked about it. */
export async function trackLocation(mine: symbol, add: () => Promise<unknown>) {
  if (mine === session) locationsPending += 1;
  try {
    await add();
  } catch {
    // Nothing to do: see above.
  } finally {
    if (mine === session) {
      locationsPending -= 1;
      recheckQuestions();
    }
  }
}

/** Runs a punch, and has Sign out and closing the tab ask until it is done. */
export async function trackPunch(punch: () => Promise<unknown>) {
  const mine = session;
  countPunch(1);
  try {
    await punch();
  } finally {
    if (mine === session) countPunch(-1);
  }
}

/** Runs `leave`, after asking about a punch or edits that it would lose. */
export function signOutSafely(leave: () => void) {
  const punch = () => punchesPending > 0;
  const location = () => locationsPending > 0;
  if (!punch() && !location()) {
    leaveSafely(leave);
    return;
  }
  ask({
    text: punch()
      ? "Your time clock change is still being saved. If you sign out now, it may be lost. Sign out anyway?"
      : "Your time is saved, but your location is still being added. Sign out without it?",
    yes: "Sign out anyway",
    no: "Stay signed in",
    onYes: () => leaveSafely(leave),
    holds: punch() ? punch : location,
  });
}

/**
 * Tracks whether a form matches what is stored. Call `markEdited` on every
 * change. `startSave` goes before the request and returns what to call once it
 * worked: if something was typed while it ran, the form stays unsaved. A form
 * that can close on its own passes an `id`, so `leaveSafely` can ask about it.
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
      recheckQuestions();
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
      recheckQuestions();
    };
  }, [form]);

  return { saved, markEdited, startSave };
}
