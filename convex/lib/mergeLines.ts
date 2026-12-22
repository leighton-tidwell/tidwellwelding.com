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
    const below = mine.slice(at + 1).find((m) => placeOf(m) >= 0);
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

/** The lines to store for a save. Without `linesWere` nobody can tell what was
 * changed, so they replace the stored ones. */
export function linesToStore<Line extends { id?: string }>(
  stored: readonly Line[],
  sent: readonly Line[],
  linesWere: readonly Line[] | undefined,
): Line[] {
  const lines = linesWere
    ? mergeLines<Line & { id: string }>(
        withIds(linesWere),
        withIds(sent),
        withIds(stored),
      )
    : withIds(sent);
  if (new Set(lines.map((line) => line.id)).size !== lines.length) {
    throw new Error("Two lines have the same id");
  }
  return lines;
}
