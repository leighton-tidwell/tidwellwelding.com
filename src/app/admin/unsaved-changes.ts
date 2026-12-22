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

/** Runs `leave`, at once if no edits are lost by it, else after asking.
 * `words` is for a step that does more than leave the form, and `stay` runs
 * when they do not go. `stillLeaving` turning false drops the question. */
export function leaveSafely(
  leave: () => void,
  {
    only,
    words = {
      text: "Your changes are not saved. Leave without saving them?",
      yes: "Leave without saving",
    },
    stay,
    stillLeaving = () => true,
  }: {
    only?: symbol;
    words?: { text: string; yes: string };
    stay?: () => void;
    stillLeaving?: () => boolean;
  } = {},
) {
  if (!hasUnsaved(only)) {
    leave();
    return;
  }
  ask({
    ...words,
    no: "Keep editing",
    onYes: leave,
    onNo: stay,
    holds: () => hasUnsaved(only) && stillLeaving(),
  });
}

/** Stands for one person's time signed in on this tab. */
let session = Symbol("session");
let ended = false;
export const currentSession = () => session;
/** Whether that person has signed out, with nobody signed in since. */
export const sessionEnded = () => ended;

/** For when they sign out or are signed out. A question is about the screen
 * that is going away, so it goes too. */
export function endSession() {
  ended = true;
  dropQuestions();
}

/** Starts the next person clean: what the last one had on its way by now must
 * not switch off their punch buttons or question them. */
export function startSession() {
  session = Symbol("session");
  ended = false;
  locationsPending = 0;
  locationsSending = 0;
  countPunch(-punchesPending);
  dropQuestions();
}

const holdTab = (event: BeforeUnloadEvent) => event.preventDefault();

/** Punches still on their way to the server. They go on after their screen
 * closes, so they are counted here and not tied to a component. Changing
 * screens loses nothing; signing out or closing the tab does. */
let punchesPending = 0;

/** Locations being added to punches already saved. Sign out asks about
 * these. Closing the tab asks only once one is being sent, and that question
 * comes from the Convex client. */
let locationsPending = 0;

/** Those of them that are found and on their way to the server. */
let locationsSending = 0;

const pendingWatchers = new Set<() => void>();

function pendingChanged() {
  for (const changed of pendingWatchers) changed();
  recheckQuestions();
}

function countPunch(change: number) {
  punchesPending += change;
  if (punchesPending > 0) window.addEventListener("beforeunload", holdTab);
  else window.removeEventListener("beforeunload", holdTab);
  pendingChanged();
}

function usePending<T extends boolean | number>(read: () => T, none: T): T {
  return useSyncExternalStore(
    (changed) => {
      pendingWatchers.add(changed);
      return () => pendingWatchers.delete(changed);
    },
    read,
    () => none,
  );
}

const punchPending = () => punchesPending > 0;
const locationPending = () => locationsPending > 0;

/** Whether a punch is being saved, also one tapped before leaving the screen. */
export const usePunchPending = () => usePending(punchPending, false);
/** Whether a saved punch still waits for its location. */
export const useLocationPending = () => usePending(locationPending, false);
const timeSends = () => punchesPending + locationsSending;
/** How many punches and locations are on their way to the server. */
export const useTimeSends = () => usePending(timeSends, 0);

/** Finds a location and adds it to its punch. A punch counts without one, so a failure
 * stays quiet: the shift already says that no location came.
 * `mine` is the session at the tap: a punch can be saved after the next person
 * has signed in, who must not be asked about it. */
export async function trackLocation<Where>(
  mine: symbol,
  find: Promise<Where>,
  add: (where: Where) => Promise<unknown>,
) {
  let sending = 0;
  if (mine === session) {
    locationsPending += 1;
    pendingChanged();
  }
  try {
    const where = await find;
    if (mine === session) {
      sending = 1;
      locationsSending += sending;
      pendingChanged();
    }
    await add(where);
  } catch {
    // Nothing to do: see above.
  } finally {
    if (mine === session) {
      locationsPending -= 1;
      locationsSending -= sending;
      pendingChanged();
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
  if (!punchPending() && !locationPending()) {
    leaveSafely(leave);
    return;
  }
  ask({
    text: punchPending()
      ? "Your time clock change is still being saved. If you sign out now, it may be lost. Sign out anyway?"
      : "Your time is saved. Your location is still being added. Sign out without it?",
    yes: "Sign out anyway",
    no: "Stay signed in",
    onYes: () => leaveSafely(leave),
    holds: punchPending() ? punchPending : locationPending,
  });
}

/**
 * Tracks whether a form matches what is stored. Call `markEdited` on every
 * change. `startSave` goes before the request and returns what to call once it
 * worked: if something was typed while it ran, the form stays unsaved. A form
 * that other code may close passes an `id`, so `leaveSafely` can ask about it;
 * its own Cancel uses `leaveForm`.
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

  /** For the form's own Cancel: asks first if something was typed in it. */
  const leaveForm = useCallback(
    (leave: () => void) => leaveSafely(leave, { only: form }),
    [form],
  );

  return { saved, markEdited, startSave, leaveForm };
}
