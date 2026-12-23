"use client";

import { useLayoutEffect, useRef } from "react";
import { parseMoneyToCents } from "@/lib/invoice-format";
import {
  type Clash,
  clashesIn,
  mergeLines,
} from "../../../convex/lib/mergeLines";
import { quantityProblem } from "../../../convex/lib/quantity";

/** Changed lines, with the stored ones that they were changed from. `clashes`
 * are those that somebody else changed too, for as long as they are not saved. */
export type EditedLines<Line> = {
  was: Line[];
  now: Line[];
  clashes?: Map<string, Clash>;
};

type AnyLine = { id: string };

/** The lines to show: the changes over whatever is stored by now, so a line
 * that somebody else saved meanwhile is there too. Without any, there is
 * `blank` to start in. */
export function shownLines<Line extends AnyLine>(
  edited: EditedLines<Line> | undefined,
  stored: Line[],
  blank: Line,
): Line[] {
  const lines = edited ? merged(edited, stored) : stored;
  return lines.length > 0 ? lines : [blank];
}

/** One more change to the lines on show. */
export function changeLines<Line extends AnyLine>(
  edited: EditedLines<Line> | undefined,
  stored: Line[],
  blank: Line,
  change: (lines: Line[]) => Line[],
): EditedLines<Line> {
  const shown = shownLines(edited, stored, blank);
  return {
    ...edited,
    was: seenLines(edited, stored, shown),
    now: change(shown),
  };
}

/** The clashes that a save of the lines on show would still decide. */
export function lineClashes<Line extends AnyLine>(
  { clashes }: EditedLines<Line>,
  stored: Line[],
  shown: Line[],
): Map<string, Clash> {
  const left = new Map<string, Clash>();
  for (const line of shown) {
    const clash = clashes?.get(line.id);
    const saved = byId(stored, line.id);
    if (clash === "removed" && !saved) left.set(line.id, clash);
    if (!clash || clash === "removed" || !saved) continue;
    const boxes = clash.filter((name) => {
      const box = name as keyof Line & string;
      return !readsSame(box, line[box], saved[box]);
    });
    if (boxes.length > 0) left.set(line.id, boxes);
  }
  return left;
}

/** The lines removed here that somebody else has changed since, as they were
 * and with the boxes that changed. */
export function removedClashes<Line extends AnyLine>(
  { was }: EditedLines<Line>,
  stored: Line[],
  shown: Line[],
): { line: Line; saved: Line; boxes: string[] }[] {
  return was.flatMap((line) => {
    const saved = byId(stored, line.id);
    if (!saved || byId(shown, line.id)) return [];
    const boxes = (Object.keys(saved) as (keyof Line & string)[]).filter(
      (box) => !readsSame(box, line[box], saved[box]),
    );
    return boxes.length > 0 ? [{ line, saved, boxes }] : [];
  });
}

/** The clashes so far, with those that newly `stored` lines bring. */
function withClashes<Line extends AnyLine>(
  { was, now, clashes }: EditedLines<Line>,
  stored: Line[],
): Map<string, Clash> {
  const all = new Map(clashes);
  const fresh = clashesIn(was, now, stored, readsSame);
  for (const [id, clash] of fresh) {
    const before = all.get(id);
    all.set(
      id,
      clash === "removed" || !before || before === "removed"
        ? clash
        : [...new Set([...before, ...clash])],
    );
  }
  return all;
}

/** The stored lines, as this person has seen them. A line that is off the
 * screen keeps the version it was removed from, so undoing that is not a change
 * to a price that somebody else has corrected since. */
const seenLines = <Line extends AnyLine>(
  edited: EditedLines<Line> | undefined,
  stored: Line[],
  shown: Line[],
) =>
  stored.map((line) =>
    byId(shown, line.id) ? line : (byId(edited?.was ?? [], line.id) ?? line),
  );

/** What is left to save once the lines on `screen` are stored. `then` is what
 * was edited when they were sent, and `edited` what is now. A line that was not
 * `sent`, being blank, stays: somebody may be about to type in it. */
export function linesAfterSave<Line>(
  edited: EditedLines<Line> | undefined,
  then: EditedLines<Line> | undefined,
  screen: Line[],
  sent: (line: Line) => boolean,
): EditedLines<Line> | undefined {
  if (!edited || !then) return edited;
  const was = screen.filter(sent);
  if (edited !== then) return { was, now: edited.now };
  return was.length === screen.length ? undefined : { was, now: screen };
}

/**
 * Starts the changes over from the `stored` lines each time those change. So
 * a box that somebody else has saved with the same value is no change any more,
 * and can't come back over what is saved after that. It waits for a running
 * save, whose `linesAfterSave` needs what was sent.
 */
export function useFreshLines<Line extends AnyLine>(
  stored: Line[] | undefined,
  sending: boolean,
  startOver: (next: (edited: EditedLines<Line>) => EditedLines<Line>) => void,
) {
  const latest = useRef(startOver);
  const from = useRef(stored);
  useLayoutEffect(() => {
    latest.current = startOver;
  });
  useLayoutEffect(() => {
    if (!stored || sending || from.current === stored) return;
    from.current = stored;
    latest.current((edited) => {
      const now = merged(edited, stored);
      const clashes = withClashes(edited, stored);
      return { was: seenLines(edited, stored, now), now, clashes };
    });
  }, [stored, sending]);
}

const byId = <Line extends AnyLine>(lines: Line[], id: string) =>
  lines.find((line) => line.id === id);

const merged = <Line extends AnyLine>(
  edited: EditedLines<Line>,
  stored: Line[],
) => mergeLines(edited.was, realChanges(edited, stored), stored);

/** The changed lines without the boxes that only look changed, such as 10 typed
 * over 10.00, once what is stored in them is something else: that is what the
 * form called saved. */
function realChanges<Line extends AnyLine>(
  { was, now }: EditedLines<Line>,
  stored: Line[],
): Line[] {
  return now.map((line) => {
    const before = byId(was, line.id);
    if (!before) return line;
    const saved = byId(stored, line.id);
    const boxes = Object.keys(line) as (keyof Line & string)[];
    const back = boxes.filter(
      (box) =>
        line[box] !== before[box] &&
        saved?.[box] !== before[box] &&
        readsSame(box, line[box], before[box]),
    );
    return back.length === 0
      ? line
      : { ...line, ...Object.fromEntries(back.map((b) => [b, before[b]])) };
  });
}

function readsSame(box: string, a: unknown, b: unknown): boolean {
  const [one, two] = [String(a).trim(), String(b).trim()];
  if (one === two) return true;
  if (box === "qty") {
    // One that can't be used is no number yet, so it is not the same as one.
    return (
      !quantityProblem(one) &&
      !quantityProblem(two) &&
      Number(one) === Number(two)
    );
  }
  if (box !== "rate") return false;
  // An empty price is saved as 0.
  const cents = parseMoneyToCents(one || "0");
  return cents !== null && cents === parseMoneyToCents(two || "0");
}
