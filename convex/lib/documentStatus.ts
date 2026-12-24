import { v } from "convex/values";
import { addDays, dayOf, dayToInstant } from "./dates";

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

/** How far along each status is. A quote's two answers are equally far, so
 * going from one to the other undoes the first. */
const RANK: Record<QuoteStatus | InvoiceStatus, number> = {
  draft: 0,
  sent: 1,
  accepted: 2,
  declined: 2,
  paid: 2,
  void: 3,
};

/** Whether a move has to say why: one that undoes something, or voids an
 * invoice. The usual way forward asks nothing. */
export function statusNeedsReason(
  from: QuoteStatus | InvoiceStatus,
  to: QuoteStatus | InvoiceStatus,
): boolean {
  return from !== to && (to === "void" || RANK[to] <= RANK[from]);
}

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

/** How long a quote's price holds when nobody picks a date. */
export const QUOTE_VALID_DAYS = 7;

export function defaultValidUntil(issuedAt: number): number {
  return dayToInstant(addDays(dayOf(issuedAt), QUOTE_VALID_DAYS)) as number;
}

/** Said by the box and by the server, so the two cannot drift apart. */
export const VALID_UNTIL_MESSAGE =
  "A quote cannot expire before its quote date. Pick that day or a later one.";
