import { mergeLines } from "../../../convex/lib/mergeLines";

/** Changed lines, with the stored ones that they were changed from. */
export type EditedLines<Line> = { was: Line[]; now: Line[] };

/** The lines to show: the changes over whatever is stored by now, so a line
 * that somebody else saved meanwhile is there too. */
export const shownLines = <Line extends { id: string }>(
  edited: EditedLines<Line> | undefined,
  stored: Line[],
): Line[] => (edited ? mergeLines(edited.was, edited.now, stored) : stored);

/** One more change to the lines on show. */
export const changeLines = <Line extends { id: string }>(
  edited: EditedLines<Line> | undefined,
  stored: Line[],
  change: (lines: Line[]) => Line[],
): EditedLines<Line> => ({
  was: stored,
  now: change(shownLines(edited, stored)),
});

/** What is left to save once the lines `sent` are stored. `then` is what was
 * edited when they were sent, and `edited` what is now. A blank line is not
 * stored, but it stays on screen: somebody may be about to type in it. */
export function linesAfterSave<Line>(
  edited: EditedLines<Line> | undefined,
  then: EditedLines<Line> | undefined,
  sent: Line[],
  isBlank: (line: Line) => boolean,
): EditedLines<Line> | undefined {
  if (!edited || !then) return edited;
  const was = sent.filter((line) => !isBlank(line));
  if (edited !== then) return { was, now: edited.now };
  return was.length === sent.length ? undefined : { was, now: sent };
}
