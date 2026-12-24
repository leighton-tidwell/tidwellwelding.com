import { v } from "convex/values";
import { addDays, dayOf, daysBetween, dayToInstant } from "./dates";

/**
 * Where a quote or an invoice stands. Pure, so the console imports it for
 * labels and filters. "Expired" and "Overdue" are read off the dates and never
 * stored: a stored one would be wrong the morning after nobody updated it.
 */

export const QUOTE_STATUSES = [
  "draft",
  "sent",
  "accepted",
  "declined",
] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];
export const quoteStatusValidator = v.union(
  ...QUOTE_STATUSES.map((s) => v.literal(s)),
);

export const INVOICE_STATUSES = ["draft", "sent", "paid", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const invoiceStatusValidator = v.union(
  ...INVOICE_STATUSES.map((s) => v.literal(s)),
);

/** A quote still waiting on the customer after its last day reads as expired. */
export function quoteStanding(
  quote: { status: QuoteStatus; validUntil: number },
  now: number,
): QuoteStatus | "expired" {
  return quote.status === "sent" && dayOf(quote.validUntil) < dayOf(now)
    ? "expired"
    : quote.status;
}

/** A sent invoice the day after it was due reads as overdue. */
export function invoiceStanding(
  invoice: { status: InvoiceStatus; dueAt?: number },
  now: number,
): InvoiceStatus | "overdue" {
  return invoice.status === "sent" &&
    invoice.dueAt !== undefined &&
    dayOf(invoice.dueAt) < dayOf(now)
    ? "overdue"
    : invoice.status;
}

/** How a bill that is still owed is doing, in the words the console says it. */
export const INVOICE_AGES = {
  not_due: "Not due yet",
  late_30: "1 to 30 days late",
  late_60: "31 to 60 days late",
  late_61: "61 or more days late",
} as const;
export type InvoiceAge = keyof typeof INVOICE_AGES;

/** Which of those a sent invoice is in, by the same rule that calls it
 * overdue. Null for one that is not owed. */
export function invoiceAge(
  invoice: Parameters<typeof invoiceStanding>[0],
  now: number,
): InvoiceAge | null {
  if (invoice.status !== "sent") return null;
  if (
    invoice.dueAt === undefined ||
    invoiceStanding(invoice, now) !== "overdue"
  ) {
    return "not_due";
  }
  const daysLate = daysBetween(dayOf(invoice.dueAt), dayOf(now));
  if (daysLate <= 30) return "late_30";
  return daysLate <= 60 ? "late_60" : "late_61";
}

/** Whether it has gone to the customer and stands. */
export const isBilled = (status: InvoiceStatus): boolean =>
  status === "sent" || status === "paid";

/** How long a quote's price holds when nobody picks a date. */
export const QUOTE_VALID_DAYS = 7;

export function defaultValidUntil(issuedAt: number): number {
  return dayToInstant(addDays(dayOf(issuedAt), QUOTE_VALID_DAYS)) as number;
}

/** Said by the box and by the server, so the two cannot drift apart. */
export const VALID_UNTIL_MESSAGE =
  "A quote cannot expire before its quote date. Pick that day or a later one.";
