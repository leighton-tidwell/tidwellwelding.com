/** The rules for the emailed links that set a password. Nothing here needs the
 * database, so the pages use it too. */

const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long a link works. A reset can replace a password that still works, so
 * it lives shorter than an invite. */
export const LINK_HOURS = { invite: 72, reset: 24 } as const;
export type LinkPurpose = keyof typeof LINK_HOURS;

/** Links are counted over this long. */
export const LINK_WINDOW_MS = DAY;
const GAP_MS = 15 * MINUTE;
const PER_PERSON = 5;
const PER_SENDER = 20;

/**
 * When the next link may be sent, or null when that is now. Both lists hold the
 * times of links people sent: those one person got, whoever sent them, and
 * those one sender sent, to anyone. `gap: false` leaves out the wait between
 * two links to one person.
 */
export function nextLinkAt(
  toPerson: readonly number[],
  bySender: readonly number[],
  now: number,
  { gap = true } = {},
): number | null {
  /** When fewer than `most` of these are less than `period` old. */
  const free = (sent: readonly number[], most: number, period: number) => {
    const newest = sent.toSorted((a, b) => b - a)[most - 1];
    return newest === undefined ? 0 : newest + period;
  };
  const at = Math.max(
    gap ? free(toPerson, 1, GAP_MS) : 0,
    free(toPerson, PER_PERSON, LINK_WINDOW_MS),
    free(bySender, PER_SENDER, LINK_WINDOW_MS),
  );
  return at > now ? at : null;
}

/** "in 12 minutes" or "in 5 hours", rounded up. Says no clock time, because the
 * server doesn't know the reader's. */
export function inHowLong(until: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((until - now) / MINUTE));
  const [count, unit] =
    minutes < 60 ? [minutes, "minute"] : [Math.ceil(minutes / 60), "hour"];
  return `in ${count} ${unit}${count === 1 ? "" : "s"}`;
}
