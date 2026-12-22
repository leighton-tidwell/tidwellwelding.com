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

type SentLine = { id?: string; description: string; partNumber?: string };

/**
 * An id for each line of a form that was opened before lines had them. Going by
 * place alone would give a line the id of another one once a line above it is
 * gone, and somebody else's change with it. So it goes by what the line says:
 * the whole line first, then its words. With as many lines as before, a line
 * in the same place with only its words changed is still the same line. One
 * that matches nothing is new.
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
  match(({ id: _, ...boxes }) => textOf(boxes));
  match(({ partNumber = "", description }) =>
    `${partNumber}${description}`.trim() === ""
      ? null
      : textOf({ partNumber, description }),
  );
  if (sent.length === lines.length) {
    match(
      ({ id: _, partNumber: _part, description: _words, ...boxes }, place) =>
        textOf({ ...boxes, place }),
    );
  }
  return sent.map((line, i) => ({
    ...line,
    id: ids[i] ?? `line-${crypto.randomUUID()}`,
  }));
}

/** The lines to store for a save. Without `linesWere` nobody can tell what was
 * changed, so they replace the stored ones. */
export function linesToStore<Line extends SentLine>(
  stored: readonly Line[],
  sent: readonly Line[],
  linesWere: readonly Line[] | undefined,
): Line[] {
  const mine = linesWere ? withIds(sent) : idsByContent(stored, sent);
  const lines = linesWere
    ? mergeLines<Line & { id: string }>(
        withIds(linesWere),
        mine,
        withIds(stored),
      )
    : mine;
  // The sent ones too: merging would drop one of the two without a word.
  for (const some of [mine, lines]) {
    if (new Set(some.map((line) => line.id)).size !== some.length) {
      throw new Error("Two lines have the same id");
    }
  }
  return lines;
}
