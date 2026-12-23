"use client";

import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { sameBox } from "../../../convex/lib/boxes";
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
  const { saved, sending, markEdited, sendEdits, leaveForm } =
    useUnsavedChanges({
      id,
      same: sameForm(form, stored),
    });

  useStaleEdits(edits, stored, sending, (stale) =>
    keep(without(newest.current, stale)),
  );
  const { sends, ...news } = useClashes(edits, stored, sending);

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
    await sendEdits(() => sends(sent, () => send(sent)));
    keep(changedSince(newest.current, sent) as Partial<T>);
    return Object.keys(newest.current).length === 0;
  };

  return { form, edits, set, save, saved, leaveForm, ...news };
}

/**
 * Drops an edit that reads as what was stored, once something else is stored:
 * a space typed at the end, or a value that somebody else has saved too. The
 * form called such a box saved, so it can't come back as a change over what
 * another person saves next. While a save runs nothing is dropped: what is
 * stored then changes because of this form.
 */
export function useStaleEdits<T extends Record<string, string | boolean>>(
  edits: Partial<T>,
  stored: T,
  sending: boolean,
  drop: (boxes: (keyof T)[]) => void,
) {
  // Each edit that read as stored when it was last drawn, with both values.
  const matched = useRef(new Map<keyof T, { edit: unknown; was: unknown }>());
  useLayoutEffect(() => {
    if (sending) return;
    const boxes = (Object.keys(stored) as (keyof T)[]).filter(
      (box) => edits[box] !== undefined,
    );
    const stale = boxes.filter((box) => {
      const before = matched.current.get(box);
      return before?.edit === edits[box] && before?.was !== stored[box];
    });
    matched.current = new Map(
      boxes
        .filter((box) => sameBox(box as string, edits[box], stored[box]))
        .map((box) => [box, { edit: edits[box], was: stored[box] }]),
    );
    if (stale.length > 0) drop(stale);
  });
}

/** A form's own save. */
type OwnSave = {
  sent: Record<string, unknown>;
  /** What was stored when it started. */
  was: Record<string, unknown>;
  /** Undefined while it runs. */
  went?: "through" | "wrong";
  /** Whether a box that it did not send changed meanwhile. */
  others: boolean;
};

/**
 * The edited boxes that somebody else has changed too, to something else. The
 * form says so: a save sent before their change showed here is refused, and one
 * sent after it puts the edit over their value. `describedBy` is for each box,
 * and `noteId` for the note about them. `elsewhere` is whether they changed any
 * box at all since this form last saved. Save inside `sends`, with the edits:
 * whose change a sent box shows can't be told until the save has ended.
 */
export function useClashes<T extends Record<string, string | boolean>>(
  edits: Partial<T>,
  stored: T,
  sending: boolean,
) {
  const [theirs, setTheirs] = useState<(keyof T & string)[]>([]);
  const [elsewhere, setElsewhere] = useState(false);
  const own = useRef<OwnSave | null>(null);
  const drawn = useRef(stored);
  const boxes = Object.keys(stored) as (keyof T & string)[];
  const decides = (box: keyof T & string) =>
    edits[box] !== undefined && !sameBox(box, edits[box], stored[box]);

  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = stored;
    const save = own.current;
    const isSent = (box: string) => save?.sent[box] !== undefined;
    const changed = boxes.filter(
      (box) =>
        // Not there before: the record has only just loaded.
        before[box] !== undefined &&
        !sameBox(box, before[box], stored[box]) &&
        !isSent(box),
    );
    let known = theirs;
    if (changed.length > 0) setElsewhere(true);
    if (save && changed.length > 0) save.others = true;
    // The end of a save and what it stored can come in one draw, so only now.
    if (save?.went && !sending) {
      own.current = null;
      const through = save.went === "through";
      const over = boxes.filter(
        (box) =>
          isSent(box) &&
          !sameBox(box, save.was[box], stored[box]) &&
          !sameBox(box, save.sent[box], stored[box]),
      );
      changed.push(...over);
      if (through) {
        known = theirs.filter((box) => !isSent(box));
        setElsewhere(save.others || over.length > 0);
      } else if (over.length > 0) setElsewhere(true);
    }
    const left = boxes.filter(
      (box) =>
        (known.includes(box) || changed.includes(box)) &&
        edits[box] !== undefined,
    );
    if (String(left) !== String(theirs)) setTheirs(left);
  });

  const sends = useCallback(
    async <R>(sent: Record<string, unknown>, save: () => Promise<R>) => {
      const mine: OwnSave = { sent, was: drawn.current, others: false };
      own.current = mine;
      try {
        const result = await save();
        mine.went = "through";
        return result;
      } catch (err) {
        mine.went = "wrong";
        throw err;
      }
    },
    [],
  );

  const clashes = theirs.filter(decides);
  const noteId = useId();
  const describedBy = (box: keyof T & string) =>
    clashes.includes(box) ? noteId : undefined;
  return { clashes, noteId, describedBy, elsewhere, sends };
}

/** The edits without those of some boxes. */
export const without = <T extends object>(edits: T, boxes: PropertyKey[]): T =>
  Object.fromEntries(
    Object.entries(edits).filter(([box]) => !boxes.includes(box)),
  ) as T;

/** What a record said in these boxes when it was last drawn: for the server,
 * which refuses the save if somebody else has changed one since. */
export const wereIn = <Doc extends object, Box extends keyof Doc>(
  record: Doc,
  boxes: Box[],
) =>
  Object.fromEntries(boxes.map((box) => [box, record[box]])) as Partial<
    Pick<Doc, Box>
  >;

/** For a form that stays open after a save, because of what was typed in it
 * while that ran. */
export const SAVED_BEFORE =
  "Saved, but not what you typed after that. Save again to keep it.";
