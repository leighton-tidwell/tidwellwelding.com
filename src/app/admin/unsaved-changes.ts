"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ask, dropQuestions, recheckQuestions } from "./ask";

/** The forms on screen that hold edits. The nav, the Back button and Sign out
 * all have to ask, so it is kept here rather than passed through every screen.
 * It is a set because a customer's page shows two such forms at once. */
const unsaved = new Set<symbol>();

/** Those of them with a save on its way that has every edit in it. */
const sending = new Set<symbol>();

/** Those with any save on its way. More may have been typed since. */
const saving = new Set<symbol>();

/** How much of what leaving would lose is on its way: nothing, some or all. */
type OnTheirWay = "none" | "some" | "all";
type Words = Record<OnTheirWay, { text: string; yes: string }>;

/** Leaving does not call a save back, and nothing is left to say if it fails. */
const LEAVE: Words = {
  none: {
    text: "Your changes are not saved. Leave without saving them?",
    yes: "Leave without saving",
  },
  some: {
    text: "Some of your changes are not saved, and others are still being sent. If you leave now, what you typed last is lost. What is being sent may still be saved, but you won't be told if it is not. Leave anyway?",
    yes: "Leave anyway",
  },
  all: {
    text: "Your changes are still being sent. If you leave now, they may still be saved, but you won't be told if they are not. Leave anyway?",
    yes: "Leave anyway",
  },
};

/** Files on their way. Leaving their form stops them. */
let uploads = 0;

const LEAVE_UPLOAD = {
  text: "Your file is still uploading. If you leave now, the upload is cancelled and nothing is saved. Leave anyway?",
  yes: "Leave anyway",
};

/** Sends files, and has leaving say that it would stop them. */
export async function trackUpload<T>(send: () => Promise<T>): Promise<T> {
  uploads += 1;
  pendingChanged();
  try {
    return await send();
  } finally {
    uploads -= 1;
    pendingChanged();
  }
}

/** Whether leaving now would lose edits. With a form, only that one is about to
 * close, so only its edits count. */
export function hasUnsaved(only?: symbol): boolean {
  return only ? unsaved.has(only) : unsaved.size > 0;
}

/** How much of what leaving now would lose is on its way. */
function onTheirWay(only?: symbol): OnTheirWay | "upload" {
  if (uploads > 0) return "upload";
  const forms = only ? [only] : [...unsaved];
  if (forms.every((form) => sending.has(form))) return "all";
  return forms.some((form) => saving.has(form)) ? "some" : "none";
}

/** Runs `leave`, at once if no edits are lost by it, else after asking.
 * `words` is for a step that does more than leave the form, and `stay` runs
 * when they do not go. `stillLeaving` turning false drops the question. */
export function leaveSafely(
  leave: () => void,
  {
    only,
    words = LEAVE,
    stay,
    stillLeaving = () => true,
  }: {
    only?: symbol;
    words?: Words;
    stay?: () => void;
    stillLeaving?: () => boolean;
  } = {},
) {
  if (!hasUnsaved(only)) {
    leave();
    return;
  }
  const asked = onTheirWay(only);
  ask({
    ...(asked === "upload" ? LEAVE_UPLOAD : words[asked]),
    no: asked === "none" ? "Keep editing" : "Stay here",
    onYes: leave,
    onNo: stay,
    // A save that failed meanwhile makes the question a different one. It goes
    // away, so the form can say what went wrong.
    holds: () =>
      hasUnsaved(only) && onTheirWay(only) === asked && stillLeaving(),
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

const anyUnsaved = () => hasUnsaved();
/** Whether any form on screen holds edits. */
export const useHasUnsaved = () => usePending(anyUnsaved, false);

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

/** Whether two versions of a form say the same. A space at the end of a box
 * does not count: it is not saved either. */
export function sameForm<T extends Record<string, string | boolean>>(
  a: T,
  b: T,
): boolean {
  const text = (value: string | boolean | undefined) => String(value).trim();
  return Object.keys(b).every((key) => text(a[key]) === text(b[key]));
}

/** The boxes that differ from an earlier copy of the form. After a save, with
 * what was sent as that copy, only what was typed meanwhile is left. The other
 * boxes show the stored value again. Lines are compared one by one instead, in
 * `edited-lines.ts`. */
export function changedSince<T extends object>(now: T, then: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(now).filter(
      ([key, value]) => then[key as keyof T] !== value,
    ),
  ) as Partial<T>;
}

/**
 * Tracks whether a form matches what is stored. Call `markEdited` on every
 * change, and save inside `sendEdits`: if something is typed while that runs,
 * the form stays unsaved. `dropEdits` is for edits thrown away.
 *
 * `same` is whether the form reads as it is stored now, or is still empty.
 * Then there is nothing to lose, however much was typed on the way. Not while
 * a save runs, though: what is stored is about to change.
 *
 * A form that other code may close passes an `id`, so `leaveSafely` can ask
 * about it; its own Cancel uses `leaveForm`.
 */
export function useUnsavedChanges({
  id,
  same = false,
}: {
  id?: symbol;
  same?: boolean;
} = {}) {
  const [edited, setEdited] = useState(false);
  const [sends, setSends] = useState(0);
  const edits = useRef(0);
  const running = useRef(0);
  const [form] = useState(() => id ?? Symbol("form"));
  const saved = !edited || (same && sends === 0);

  const markEdited = useCallback(() => {
    edits.current += 1;
    unsaved.add(form);
    sending.delete(form);
    setEdited(true);
    pendingChanged();
  }, [form]);

  const dropEdits = useCallback(() => {
    unsaved.delete(form);
    setEdited(false);
    pendingChanged();
  }, [form]);

  /** Runs a save and gives back its result. It failed if it throws, or if it
   * resolves false, as the `run` of useWork does. */
  const sendEdits = useCallback(
    async <T>(save: () => Promise<T>): Promise<T> => {
      const at = edits.current;
      running.current += 1;
      sending.add(form);
      saving.add(form);
      setSends(running.current);
      try {
        const result = await save();
        if (result !== false && edits.current === at) dropEdits();
        return result;
      } finally {
        running.current -= 1;
        if (running.current === 0) {
          sending.delete(form);
          saving.delete(form);
        }
        setSends(running.current);
        pendingChanged();
      }
    },
    [form, dropEdits],
  );

  // After every render, because `same` can turn without a new edit, and an
  // edit adds the form before it is known whether it reads the same.
  useLayoutEffect(() => {
    if (saved === !unsaved.has(form)) return;
    if (saved) unsaved.delete(form);
    else unsaved.add(form);
    pendingChanged();
  });

  useEffect(() => {
    const onUnload = (event: BeforeUnloadEvent) => {
      if (unsaved.has(form)) event.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      unsaved.delete(form);
      sending.delete(form);
      saving.delete(form);
      pendingChanged();
    };
  }, [form]);

  /** For the form's own Cancel: asks first if something was typed in it. */
  const leaveForm = useCallback(
    (leave: () => void) => leaveSafely(leave, { only: form }),
    [form],
  );

  return {
    saved,
    /** Whether a save runs now. */
    sending: sends > 0,
    markEdited,
    sendEdits,
    dropEdits,
    leaveForm,
  };
}
