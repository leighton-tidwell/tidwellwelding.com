import { ConvexError } from "convex/values";

/** The lines of a quote, invoice or packing slip, when two people change them
 * at once. Shared by the server, for a save, and the admin's forms, for what
 * they show meanwhile. */

/** Every line with an id. One saved before lines had them goes by its place. */
export function withIds<Line extends { id?: string }>(
  lines: readonly Line[],
): (Line & { id: string })[] {
  return lines.map((line, i) => ({ ...line, id: line.id ?? `seed-${i}` }));
}

/**
 * Puts one person's changes into the lines as they are stored now. `was` is
 * what they saw, `mine` what they made of it, and `theirs` what is stored.
 *
 * It goes box by box: a box they left alone keeps the stored value. A line they
 * removed goes. One that somebody else removed goes too, unless they changed it.
 * The lines they added stay beside the ones they were added next to.
 */
export function mergeLines<Line extends { id: string }>(
  was: readonly Line[],
  mine: readonly Line[],
  theirs: readonly Line[],
): Line[] {
  const byId = (lines: readonly Line[]) =>
    new Map(lines.map((line) => [line.id, line]));
  const seen = byId(was);
  const changed = byId(mine);

  const merged = theirs.flatMap((line) => {
    const own = changed.get(line.id);
    // Not in `mine`: they removed it, or it is new and they never saw it.
    if (!own) return seen.has(line.id) ? [] : [line];
    return [{ ...line, ...changedBoxes(seen.get(line.id), own) }];
  });

  const stored = byId(theirs);
  mine.forEach((line, at) => {
    if (stored.has(line.id)) return;
    const before = seen.get(line.id);
    if (before && Object.keys(changedBoxes(before, line)).length === 0) return;
    const placeOf = (near: Line) => merged.findIndex((m) => m.id === near.id);
    const above = mine.slice(0, at).findLast((m) => placeOf(m) >= 0);
    const below = above
      ? undefined
      : mine.slice(at + 1).find((m) => placeOf(m) >= 0);
    merged.splice(
      above ? placeOf(above) + 1 : below ? placeOf(below) : merged.length,
      0,
      line,
    );
  });
  return merged;
}

function changedBoxes<Line extends object>(
  before: Line | undefined,
  now: Line,
): Partial<Line> {
  return Object.fromEntries(
    Object.entries(now).filter(
      ([box, value]) => before?.[box as keyof Line] !== value,
    ),
  ) as Partial<Line>;
}

/** What somebody else did to a line that one person has changed or removed:
 * removed it, or changed these boxes of it to something else. */
export type Clash = "removed" | string[];

/** The lines, by id, on which one person's changes and what is stored now can't
 * both be kept. `same` is whether two values of a box come to the same. */
export function clashesIn<Line extends { id: string }>(
  was: readonly Line[],
  mine: readonly Line[],
  theirs: readonly Line[],
  same: (box: string, a: unknown, b: unknown) => boolean = (_, a, b) => a === b,
): Map<string, Clash> {
  const seen = new Map(was.map((line) => [line.id, line]));
  const stored = new Map(theirs.map((line) => [line.id, line]));
  const clashes = new Map<string, Clash>();
  for (const line of mine) {
    const before = seen.get(line.id);
    if (!before) continue;
    const boxes = Object.keys(line) as (keyof Line & string)[];
    const changed = boxes.filter((b) => !same(b, line[b], before[b]));
    if (changed.length === 0) continue;
    const saved = stored.get(line.id);
    if (!saved) {
      clashes.set(line.id, "removed");
      continue;
    }
    const both = changed.filter(
      (b) => !same(b, saved[b], before[b]) && !same(b, saved[b], line[b]),
    );
    if (both.length > 0) clashes.set(line.id, both);
  }
  // The lines they removed, which somebody else has changed.
  const kept = new Set(mine.map((line) => line.id));
  for (const before of was) {
    const saved = stored.get(before.id);
    if (!saved || kept.has(before.id)) continue;
    const boxes = Object.keys({ ...before, ...saved }) as (keyof Line &
      string)[];
    const changed = boxes.filter((b) => !same(b, saved[b], before[b]));
    if (changed.length > 0) clashes.set(before.id, changed);
  }
  return clashes;
}

type SentLine = { id?: string; description: string; partNumber?: string };

/**
 * An id for each line of a form that was opened before lines had them. Going by
 * place alone would give a line the id of another one once a line above it is
 * gone, and somebody else's change with it. So it goes by what the line says:
 * the whole line first, then its words. Of two that say the same, the one in
 * the same place is it. With as many lines as before, a line that matches
 * nothing is the one that was in its place, unless another line has taken that
 * one. Otherwise it is new.
 */
function idsByContent<Line extends SentLine>(
  stored: readonly Line[],
  sent: readonly Line[],
): (Line & { id: string })[] {
  const lines = withIds(stored);
  const ids = sent.map((line) => line.id);
  /** Pairs the lines that are left and have the same key. */
  const match = (keyOf: (line: Line, place: number) => string | null) => {
    const taken = new Set(ids);
    const free = new Map<string | null, string[]>();
    lines.forEach((line, i) => {
      if (taken.has(line.id)) return;
      const key = keyOf(line, i);
      const same = free.get(key);
      if (same) same.push(line.id);
      else free.set(key, [line.id]);
    });
    sent.forEach((line, i) => {
      const key = keyOf(line, i);
      if (key !== null) ids[i] ??= free.get(key)?.shift();
    });
  };
  const textOf = (boxes: object) =>
    JSON.stringify(Object.entries(boxes).sort(([a], [b]) => (a < b ? -1 : 1)));
  match(({ id: _, ...boxes }, place) => textOf({ ...boxes, place }));
  match(({ id: _, ...boxes }) => textOf(boxes));
  match(({ partNumber = "", description }) =>
    `${partNumber}${description}`.trim() === ""
      ? null
      : textOf({ partNumber, description }),
  );
  if (sent.length === lines.length) {
    match((_, place) => String(place));
  }
  return sent.map((line, i) => ({
    ...line,
    id: ids[i] ?? `line-${crypto.randomUUID()}`,
  }));
}

/** What a person calls a line: its words, or else its part number. Empty when
 * it has neither. */
export function nameOf(line: SentLine) {
  const words = line.description.trim() || (line.partNumber ?? "").trim();
  if (words === "") return "";
  return `“${words.length > 40 ? `${words.slice(0, 39).trimEnd()}…` : words}”`;
}

/** The lines to store for a save. Without `linesWere` nobody can tell what was
 * changed, so they replace the stored ones. With it, a save that would undo
 * somebody else's change to the same box or to a line it removes, or their
 * removal of a line, is refused: it was on its way before its sender could see
 * that. Their form shows it then, and a second save, which has seen it, goes
 * through. */
export function linesToStore<Line extends SentLine>(
  stored: readonly Line[],
  sent: readonly Line[],
  linesWere: readonly Line[] | undefined,
): Line[] {
  const mine = linesWere ? withIds(sent) : idsByContent(stored, sent);
  let lines = mine;
  if (linesWere) {
    const [was, theirs] = [withIds(linesWere), withIds(stored)];
    const clashes = clashesIn(was, mine, theirs);
    if (clashes.size > 0) {
      // By the words on the page of the one who saves. Not by the number there:
      // a new blank line is not sent, so counting here can give another one.
      const called = was.map((line) => {
        const here = mine.find(({ id }) => id === line.id);
        return {
          line,
          words: (here && nameOf(here)) || nameOf(line),
          without: here ? "a line without a description" : "a line you removed",
        };
      });
      const names = called.flatMap(({ line, words, without }) => {
        if (!clashes.has(line.id)) return [];
        // Lines with the same words also get their number among the saved ones.
        const alike = called.filter((one) => one.words === words).length > 1;
        const at = theirs.findIndex(({ id }) => id === line.id) + 1;
        return [
          words && alike && at > 0
            ? `${words} (saved line ${at})`
            : words || without,
        ];
      });
      const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
      const [what, it] =
        names.length > 1 ? ["lines", "them"] : ["a line", "it"];
      throw new ConvexError(
        `Not saved. Someone else has just changed or removed ${what} that you changed too: ${names.slice(0, 3).join(", ")}${more}. Check ${it}, then save again.`,
      );
    }
    lines = mergeLines<Line & { id: string }>(was, mine, theirs);
  }
  // The sent ones too: merging would drop one of the two without a word.
  for (const some of [mine, lines]) {
    if (new Set(some.map((line) => line.id)).size !== some.length) {
      throw new Error("Two lines have the same id");
    }
  }
  return lines;
}
