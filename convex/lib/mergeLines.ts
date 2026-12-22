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

/**
 * An id for each line of a form that was opened before lines had them. Going by
 * place would give a line the id of another one once a line above it is gone,
 * and somebody else's change with it. So it goes by what the line says: the
 * whole line first, then its words. One that matches nothing is new.
 */
function idsByContent<Line extends { id?: string; description: string }>(
  stored: readonly Line[],
  sent: readonly Line[],
): (Line & { id: string })[] {
  const sentIds = new Set(sent.map((line) => line.id));
  const free = withIds(stored).filter((line) => !sentIds.has(line.id));
  const ids = sent.map((line) => line.id);
  const match = (same: (a: Line, b: Line) => boolean) =>
    sent.forEach((line, i) => {
      if (ids[i] !== undefined) return;
      const at = free.findIndex((one) => same(line, one));
      if (at >= 0) ids[i] = free.splice(at, 1)[0]?.id;
    });
  match(
    (a, b) => Object.keys(changedBoxes(a, { ...b, id: a.id })).length === 0,
  );
  match((a, b) => a.description === b.description);
  return sent.map((line, i) => ({
    ...line,
    id: ids[i] ?? `line-${crypto.randomUUID()}`,
  }));
}

/** The lines to store for a save. Without `linesWere` nobody can tell what was
 * changed, so they replace the stored ones. */
export function linesToStore<Line extends { id?: string; description: string }>(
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
