/**
 * Date-input helpers for the invoice editor.
 *
 * An `<input type="date">` speaks "YYYY-MM-DD" with no timezone attached.
 * Passing that string to `new Date(...)` parses it as midnight UTC, which is
 * the previous evening in Central time — so an invoice dated the 31st would
 * print the 30th. Both directions go through the shop's timezone instead.
 */

import { dayToInstant } from "../../convex/lib/dates";

export const SHOP_TIME_ZONE = "America/Chicago";

const DATE_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: SHOP_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Timestamp -> "YYYY-MM-DD" as read on a calendar in Granbury. */
export function toDateInputValue(ms: number): string {
  // en-CA already formats as YYYY-MM-DD.
  return DATE_PARTS.format(new Date(ms));
}

/**
 * "YYYY-MM-DD" -> a timestamp at midday shop time, or null when the text is
 * not a date the app accepts: not a real calendar day, or a year outside the
 * range in convex/lib/dates.ts. Midday keeps the calendar day stable across
 * DST changes, so a round trip cannot drift onto the neighbouring day.
 */
export function fromDateInputValue(value: string): number | null {
  return dayToInstant(value);
}
