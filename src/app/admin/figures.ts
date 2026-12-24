import { SHOP_TIME_ZONE } from "@/lib/invoice-dates";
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

export const NO_END_DATE = "No end date";

/** How long a quote's price holds, on its line in a list. */
export function formatValidUntil(ms: number | undefined): string {
  return ms === undefined ? NO_END_DATE : `Valid until ${formatDay(ms)}`;
}
