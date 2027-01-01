/**
 * The rules every date in the app follows, for the form that takes it and the
 * server function that stores it. Pure: no database, so both sides run the
 * same checks and say the same thing.
 *
 * A date box sends "YYYY-MM-DD" (or "YYYY-MM-DDTHH:MM" with a time), read as
 * Granbury time. The server takes the instant in milliseconds. Either way a
 * date has to be a real calendar day in a year the shop could mean; a box that
 * accepts "0005" has saved a typo.
 */

import { ConvexError } from "convex/values";
import { z } from "zod";
import { shopInstant, shopWallTime } from "./timesheet";

/** The years a date may fall in. Nothing the shop records predates 2000. */
export const MIN_YEAR = 2000;
export const MAX_YEAR = 2100;
/** For the `min` and `max` of a date box, so its picker stops there too. */
export const MIN_DAY = `${MIN_YEAR}-01-01`;
export const MAX_DAY = `${MAX_YEAR}-12-31`;

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
/** The furthest a JavaScript date reaches either side of 1970, in ms. */
const MAX_DATE_MS = 8.64e15;

const YEAR_RANGE = `Enter a year from ${MIN_YEAR} to ${MAX_YEAR}.`;

const two = (n: number) => String(n).padStart(2, "0");

function daysInMonth(year: number, month: number): number {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][
    month - 1
  ] as number;
}

/** False for February 31st and the like, which Date would roll into March. */
function isCalendarDay(year: number, month: number, day: number): boolean {
  return (
    month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)
  );
}

type Parts = [
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
];

/** The numbers in a date or date-and-time string, or null when it is neither
 * shape or names a day or time that does not exist. */
function partsOf(value: string, shape: RegExp): Parts | null {
  const match = shape.exec(value);
  if (!match) return null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0] = match
    .slice(1)
    .map(Number);
  if (!isCalendarDay(year, month, day) || hour > 23 || minute > 59) return null;
  return [year, month, day, hour, minute];
}

function inYears(year: number, minYear = MIN_YEAR): boolean {
  return year >= minYear && year <= MAX_YEAR;
}

/** What `<input type="date">` sends: a real day in a year the shop could mean. */
export const dayInput = z
  .string()
  .refine((value) => partsOf(value, DAY) !== null, {
    error: "Enter a full date, like 03/14/2027.",
    abort: true,
  })
  .refine((value) => inYears(Number(value.slice(0, 4))), {
    error: YEAR_RANGE,
  });

/** False for the hour the clocks skip in spring: no Granbury clock reads it. */
function isOnTheClock(value: string): boolean {
  const parts = partsOf(value, DAY_TIME);
  if (!parts) return false;
  const wall = shopWallTime(shopInstant(...parts));
  return wall.hour === parts[3] && wall.minute === parts[4];
}

/** What `<input type="datetime-local">` sends, held to the same rules. */
export const dayTimeInput = z
  .string()
  .refine((value) => partsOf(value, DAY_TIME) !== null, {
    error: "Enter a full date and time.",
    abort: true,
  })
  .refine((value) => inYears(Number(value.slice(0, 4))), {
    error: YEAR_RANGE,
    abort: true,
  })
  .refine(isOnTheClock, {
    error: "The clocks skip that hour in spring. Enter a time before or after.",
  });

/**
 * An instant in milliseconds, from the first moment of `minYear` to the last
 * of MAX_YEAR in Granbury. The bounds are compared as instants because a
 * formatted year has no era: 2050 BC would read back as "2050".
 */
function instantIn(minYear: number) {
  const earliest = shopInstant(minYear, 1, 1, 0);
  const tooLate = shopInstant(MAX_YEAR + 1, 1, 1, 0);
  // zod turns NaN and Infinity away itself, so its message is set here too.
  return z
    .number({ error: "is not a date." })
    .refine((ms) => Math.abs(ms) <= MAX_DATE_MS, {
      error: "is not a date.",
      abort: true,
    })
    .refine((ms) => ms >= earliest && ms < tooLate, {
      error: `needs a year from ${minYear} to ${MAX_YEAR}.`,
    });
}

const firstMessage = (error: z.ZodError) =>
  error.issues[0]?.message ?? "is not a date.";

/** "YYYY-MM-DD" as a calendar in Granbury reads `ms`. */
export function dayOf(ms: number): string {
  const p = shopWallTime(ms);
  return `${String(p.year).padStart(4, "0")}-${two(p.month)}-${two(p.day)}`;
}

/**
 * Midday Granbury time on "YYYY-MM-DD", or null when the text is not a date
 * the app accepts. Midday keeps the calendar day stable across DST changes.
 */
export function dayToInstant(day: string): number | null {
  const parsed = dayInput.safeParse(day.trim());
  const parts = parsed.success ? partsOf(parsed.data, DAY) : null;
  if (!parts) return null;
  return shopInstant(parts[0], parts[1], parts[2], 12);
}

/** The instant a Granbury wall clock reads "YYYY-MM-DDTHH:MM", or null. */
export function dayTimeToInstant(value: string): number | null {
  const parsed = dayTimeInput.safeParse(value.trim());
  const parts = parsed.success ? partsOf(parsed.data, DAY_TIME) : null;
  return parts ? shopInstant(...parts) : null;
}

/**
 * Both instants a Granbury clock reads "YYYY-MM-DDTHH:MM" on the night the
 * clocks go back, or null for a time that comes round only once. A form has to
 * ask which one was meant: the two are an hour of pay apart.
 */
export function repeatedTime(
  value: string,
): { first: number; second: number } | null {
  const at = dayTimeToInstant(value);
  if (at === null) return null;
  const hour = 60 * 60 * 1000;
  const reads = (ms: number) => {
    const { hour: h, minute } = shopWallTime(ms);
    return `${dayOf(ms)} ${h}:${minute}`;
  };
  if (reads(at - hour) === reads(at)) return { first: at - hour, second: at };
  if (reads(at + hour) === reads(at)) return { first: at, second: at + hour };
  return null;
}

/** The calendar day `days` after "YYYY-MM-DD", which must be a real day. */
export function addDays(day: string, days: number): string {
  const parts = partsOf(day, DAY);
  if (!parts) throw new Error(`addDays was given "${day}", which is not a day`);
  const [year, month, date] = parts;
  const moved = new Date(Date.UTC(year, month - 1, date + days));
  return `${moved.getUTCFullYear()}-${two(moved.getUTCMonth() + 1)}-${two(moved.getUTCDate())}`;
}

export type DayRule = {
  /** An empty box is a problem. Without this, empty means "no date". */
  required?: boolean;
  /** The earliest day allowed, as "YYYY-MM-DD", and what to say before it. */
  notBefore?: { day: string; message: string };
  /** The latest one, and what to say after it. */
  notAfter?: { day: string; message: string };
};

/**
 * Why a date box's value cannot be used, in words for the person typing, or
 * null when it can. The message names the problem and the fix.
 */
export function dayProblem(value: string, rule: DayRule = {}): string | null {
  const text = value.trim();
  if (text === "") {
    return rule.required ? "Enter a full date, like 03/14/2027." : null;
  }
  const parsed = dayInput.safeParse(text);
  if (!parsed.success) return firstMessage(parsed.error);
  if (rule.notBefore && parsed.data < rule.notBefore.day) {
    return rule.notBefore.message;
  }
  if (rule.notAfter && parsed.data > rule.notAfter.day) {
    return rule.notAfter.message;
  }
  return null;
}

/** The due date as it is stored, or an error unless it is a real day from today
 * to a year ahead. `now` is the server's clock. */
export function requireDueDay(day: string, now: number): string {
  const today = dayOf(now);
  const nextYear = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
  const problem = dayProblem(day, {
    required: true,
    notBefore: { day: today, message: "Choose today or a later day." },
    // Compared as text, so February 29 works as a limit in any year.
    notAfter: { day: nextYear, message: "Choose a day within one year." },
  });
  if (problem) throw new ConvexError(problem);
  return day.trim();
}

/** dayProblem for a date-and-time box. Order rules stay with the form. */
export function dayTimeProblem(value: string): string | null {
  const parsed = dayTimeInput.safeParse(value.trim());
  return parsed.success ? null : firstMessage(parsed.error);
}

export type DateRule = {
  /** The earliest day allowed, as an instant, and what to say before it. */
  notBefore?: { at: number; message: string };
  /** For dates that reach further back than the shop's records, like a hire date. */
  minYear?: number;
};

/**
 * Refuse a date the server was sent unless it is a real one in an allowed
 * year, and on or after `notBefore` when the rule has one. Returns the date
 * so it can be stored on the same line. `label` starts the message.
 */
export function requireDate(
  ms: number,
  label: string,
  rule: DateRule = {},
): number {
  const parsed = instantIn(rule.minYear ?? MIN_YEAR).safeParse(ms);
  if (!parsed.success) {
    throw new ConvexError(`${label} ${firstMessage(parsed.error)}`);
  }
  if (rule.notBefore && dayOf(ms) < dayOf(rule.notBefore.at)) {
    throw new ConvexError(rule.notBefore.message);
  }
  return ms;
}

/**
 * True when both instants fall on the same Granbury calendar day. A form sends
 * back the dates it was given, so "same day as stored" means "not edited", and
 * a record saved before these rules existed can still be saved again. False
 * when either side is missing, is not a real instant, or is outside the years
 * `dayOf` can name, and when the two are two days or more apart.
 */
export function sameDay(a: number | undefined, b: number | undefined): boolean {
  const shown = (ms: number | undefined): ms is number =>
    ms !== undefined && Number.isFinite(ms) && Math.abs(ms) <= MAX_DATE_MS;
  // Within two days as well: a formatted year has no era, so a day in 2050 BC
  // would otherwise read the same as that day in 2050.
  return (
    shown(a) &&
    shown(b) &&
    Math.abs(a - b) < 2 * 24 * 60 * 60 * 1000 &&
    dayOf(a) === dayOf(b)
  );
}
