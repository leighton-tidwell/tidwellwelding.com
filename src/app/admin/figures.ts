import { SHOP_TIME_ZONE, toDateInputValue } from "@/lib/invoice-dates";
import { formatMoney } from "@/lib/invoice-format";
import type { InvoiceStatus } from "../../../convex/lib/documentStatus";

/**
 * A money figure in the parts the console sets differently: the sign and
 * currency mark (light), the whole amount, and the cents (smaller, muted).
 * The text is always formatMoney's, so the parts join back to exactly what
 * the PDF prints.
 */
export function splitMoney(cents: number): {
  lead: string;
  whole: string;
  fraction: string;
} {
  const text = formatMoney(cents);
  const match = /^(-?\$)([\d,]+)(\.\d+)?$/.exec(text);
  if (!match) return { lead: "", whole: text, fraction: "" };
  const [, lead = "", whole = text, fraction = ""] = match;
  return { lead, whole, fraction };
}

/** "$1,988": a bar's own figure, where cents would only crowd it. */
export function wholeDollars(cents: number): string {
  return formatMoney(Math.round(cents / 100) * 100).replace(/\.00$/, "");
}

/**
 * Each part's share of them all, in words. The whole percents add up to 100:
 * the points that rounding down leaves go to the parts that lost the most.
 * Never "100%" while a part of it is still something else.
 */
export function percentsOf(parts: readonly number[]): string[] {
  const whole = parts.reduce((sum, part) => sum + part, 0);
  if (whole === 0) return parts.map(() => "0%");
  const floors = parts.map((part) => Math.floor((part * 100) / whole));
  const spare = 100 - floors.reduce((sum, floor) => sum + floor, 0);
  const lost = (i: number) => ((parts[i] ?? 0) * 100) % whole;
  const raised = new Set(
    [...parts.keys()].sort((a, b) => lost(b) - lost(a)).slice(0, spare),
  );
  return parts.map((part, i) => {
    const share = part / whole;
    if (share > 0 && share < 0.01) return "under 1%";
    if (share < 1 && share > 0.99) return "over 99%";
    return `${(floors[i] ?? 0) + (raised.has(i) ? 1 : 0)}%`;
  });
}

/** "3h 05m", or "45m". */
export function hoursAndMinutes(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}

/** Paid and void are final: those records get a stamp rather than a tag. */
export function isSettled(status: InvoiceStatus): status is "paid" | "void" {
  return status === "paid" || status === "void";
}

/** Keeps "AM" and "PM" on the line of their time. */
export const unbroken = (format: Intl.DateTimeFormat) => ({
  format: (ms: number) => format.format(ms).replace(/\s(?=[AP]M)/g, "\u00a0"),
});

const clock = unbroken(
  new Intl.DateTimeFormat("en-US", {
    timeZone: SHOP_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
  }),
);

/** "1:34 PM" at the shop. */
export function formatClock(ms: number): string {
  return clock.format(ms);
}

/** "Nov 24, 2026": dates in a title block or on the paper preview. */
export function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", {
    timeZone: SHOP_TIME_ZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** "today at 1:34 PM", "on Nov 24, 2026 at 1:34 PM": inside a sentence. */
export const dayAndTime = (ms: number) =>
  `${formatDay(ms) === formatDay(Date.now()) ? "today" : `on ${formatDay(ms)}`} at ${formatClock(ms)}`;

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many days ago that was, by the shop's calendar. */
export function daysAgo(ms: number): number {
  const day = (at: number) => Date.parse(toDateInputValue(at)) / DAY_MS;
  return day(Date.now()) - day(ms);
}

/** "today", "12 days ago", "2 months ago": how old something is, roughly. */
export function formatAgo(ms: number): string {
  const days = daysAgo(ms);
  if (days < 1) return "today";
  const [count, unit] =
    days < 31
      ? [days, "day"]
      : days < 365
        ? [Math.floor(days / 30.5), "month"]
        : [Math.floor(days / 365), "year"];
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

/** "Jan 2, 2027": the date on a document. It is a day, kept as its start in UTC, so
 * the shop's time zone would make it the day before. */
export function formatEditionDay(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** The same day from "2027-01-02", as a loaded document's words have it. */
export const editionDayOf = (day: string): number =>
  Date.parse(`${day}T00:00:00Z`);

export const NO_END_DATE = "No end date";

/** How long a quote's price holds, on its line in a list. */
export function formatValidUntil(ms: number | undefined): string {
  return ms === undefined ? NO_END_DATE : `Valid until ${formatDay(ms)}`;
}
