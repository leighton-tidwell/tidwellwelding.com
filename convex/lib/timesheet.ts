/**
 * Time-clock arithmetic: the shop's workweek, weekly totals with overtime,
 * the open-shift flag and the payroll CSV. Pure: no database, so the client
 * shows the same numbers the server exports.
 *
 * The workweek runs Monday 00:00 to the next Monday 00:00, Granbury time.
 * Overtime is work past 40 hours in one workweek. Breaks are unpaid.
 * Spec: docs/admin-rbac-jobs.md, "Time clock".
 */

// Self-contained (no src/ import) because local/seed.mjs runs this module
// directly under Node; src/lib/invoice-dates.ts holds the same zone.
export const SHOP_TIME_ZONE = "America/Chicago";
export const OVERTIME_AFTER_MINUTES = 40 * 60;
export const OVERTIME_MULTIPLIER = 1.5;
/** A shift still open after this long is flagged for the manager and HR. */
export const LONG_SHIFT_MS = 12 * 60 * 60 * 1000;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export type EntryKind = "shop" | "job" | "break";
export type EntrySpan = {
  kind: EntryKind;
  startedAt: number;
  endedAt?: number;
};

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: SHOP_TIME_ZONE,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  second: "numeric",
  weekday: "short",
  hourCycle: "h23",
});

export type LocalParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Monday
};

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** What a Granbury wall clock and calendar read at `ms`. */
export function shopWallTime(ms: number): LocalParts {
  const got: Record<string, string> = {};
  for (const p of PARTS.formatToParts(new Date(ms))) got[p.type] = p.value;
  return {
    year: Number(got.year),
    month: Number(got.month),
    day: Number(got.day),
    hour: Number(got.hour),
    minute: Number(got.minute),
    second: Number(got.second),
    weekday: WEEKDAYS.indexOf(got.weekday ?? ""),
  };
}

/** The instant a Granbury wall clock reads this date and time. */
export function shopInstant(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
): number {
  const asUtc = Date.UTC(year, month - 1, day, hour, minute);
  // Correct by the zone's offset; a second pass settles DST-change days.
  let guess = asUtc;
  for (let i = 0; i < 2; i++) {
    const p = shopWallTime(guess);
    const wall = Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      p.hour,
      p.minute,
      p.second,
    );
    guess += asUtc - wall;
  }
  return guess;
}

/** 00:00 Granbury time of the calendar day holding `ms`. */
export function shopDayStart(ms: number): number {
  const p = shopWallTime(ms);
  return shopInstant(p.year, p.month, p.day);
}

/** Monday 00:00 Granbury time of the workweek holding `ms`. */
export function shopWeekStart(ms: number): number {
  const p = shopWallTime(ms);
  const monday = new Date(Date.UTC(p.year, p.month - 1, p.day - p.weekday));
  return shopInstant(
    monday.getUTCFullYear(),
    monday.getUTCMonth() + 1,
    monday.getUTCDate(),
  );
}

/** The Monday after, by calendar: 167 or 169 hours across a DST change. */
export function nextWeekStart(weekStart: number): number {
  return shopWeekStart(weekStart + 7 * DAY + 12 * 60 * MINUTE);
}

/** "YYYY-MM-DD" of a workweek's Monday, as payroll labels it. */
export function weekLabel(weekStart: number): string {
  const p = shopWallTime(weekStart);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Milliseconds of one entry inside [from, to), counting an open entry up to now. */
function msWithin(
  entry: EntrySpan,
  from: number,
  to: number,
  now: number,
): number {
  const end = Math.min(entry.endedAt ?? now, to);
  const start = Math.max(entry.startedAt, from);
  return end > start ? end - start : 0;
}

export type WeekTotals = {
  workedMinutes: number;
  breakMinutes: number;
  regularMinutes: number;
  overtimeMinutes: number;
};

/** The whole minutes of one stretch, counting an open one up to now. */
export const entryMinutes = (
  entry: Pick<EntrySpan, "startedAt" | "endedAt">,
  now: number,
): number => Math.round(((entry.endedAt ?? now) - entry.startedAt) / MINUTE);

/** Minutes worked on each day of a workweek, Monday first. Each day is what it
 * adds to the running total, so the seven add up to `workedMinutes`. */
export function dayMinutes(
  entries: readonly EntrySpan[],
  weekStart: number,
  now: number,
): number[] {
  const monday = shopWallTime(weekStart);
  const midnight = (day: number) =>
    shopInstant(monday.year, monday.month, monday.day + day);
  const upTo = (day: number) => {
    let ms = 0;
    for (const e of entries) {
      if (e.kind !== "break") ms += msWithin(e, weekStart, midnight(day), now);
    }
    return Math.round(ms / MINUTE);
  };
  return Array.from({ length: 7 }, (_, day) => upTo(day + 1) - upTo(day));
}

/** Totals for the workweek starting at `weekStart`, split at its edges. */
export function weekTotals(
  entries: readonly EntrySpan[],
  weekStart: number,
  now: number,
): WeekTotals {
  const weekEnd = nextWeekStart(weekStart);
  // Sum exact time first and round once, so short entries are not each
  // rounded down and payroll does not lose a minute per switch.
  let workedMs = 0;
  let breakMs = 0;
  for (const e of entries) {
    const ms = msWithin(e, weekStart, weekEnd, now);
    if (e.kind === "break") breakMs += ms;
    else workedMs += ms;
  }
  const worked = Math.round(workedMs / MINUTE);
  const breaks = Math.round(breakMs / MINUTE);
  const regular = Math.min(worked, OVERTIME_AFTER_MINUTES);
  return {
    workedMinutes: worked,
    breakMinutes: breaks,
    regularMinutes: regular,
    overtimeMinutes: worked - regular,
  };
}

export function isLongOpenShift(
  shift: { startedAt: number; endedAt?: number },
  now: number,
): boolean {
  return shift.endedAt === undefined && now - shift.startedAt > LONG_SHIFT_MS;
}

export type PayRate = { centsPerHour: number; effectiveFrom: number };

/** The rate in effect at `at`: the latest one that had started by then. Pass
 * them in the order they were set: of two that start together, the second is a
 * correction of the first. */
export function rateOn(rates: readonly PayRate[], at: number): number | null {
  let best: PayRate | null = null;
  for (const r of rates) {
    if (
      r.effectiveFrom <= at &&
      (!best || r.effectiveFrom >= best.effectiveFrom)
    )
      best = r;
  }
  return best?.centsPerHour ?? null;
}

/**
 * One CSV field. Quotes when needed, and defuses cells a spreadsheet would
 * run as a formula (=, +, -, @), since names are typed by people.
 */
export function csvField(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export type PayrollRow = {
  name: string;
  email: string;
  regularMinutes: number;
  overtimeMinutes: number;
  centsPerHour: number | null;
  /** Whether the person's week was approved when this was exported. */
  approved: boolean;
};

const hours = (minutes: number) => (minutes / 60).toFixed(2);
const dollars = (cents: number) => (cents / 100).toFixed(2);

/** The weekly payroll export. A person with no rate gets hours and blanks. */
export function payrollCsv(week: string, rows: readonly PayrollRow[]): string {
  const header = [
    "week_start",
    "name",
    "email",
    "regular_hours",
    "overtime_hours",
    "rate_per_hour",
    "regular_pay",
    "overtime_pay",
    "total_pay",
    "week_approved",
  ].join(",");
  const lines = rows.map((r) => {
    const money =
      r.centsPerHour === null
        ? ["", "", "", ""]
        : (() => {
            const rate = r.centsPerHour;
            const regular = Math.round((r.regularMinutes * rate) / 60);
            const overtime = Math.round(
              (r.overtimeMinutes * rate * OVERTIME_MULTIPLIER) / 60,
            );
            return [
              dollars(rate),
              dollars(regular),
              dollars(overtime),
              dollars(regular + overtime),
            ];
          })();
    return [
      week,
      csvField(r.name),
      csvField(r.email),
      hours(r.regularMinutes),
      hours(r.overtimeMinutes),
      ...money,
      r.approved ? "yes" : "no",
    ].join(",");
  });
  return [header, ...lines].join("\r\n");
}
