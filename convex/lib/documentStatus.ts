import { v } from "convex/values";
import { addDays, dayOf, dayToInstant } from "./dates";

/**
 * Where a quote or an invoice stands. Pure, so the console imports it for
 * labels and filters. "Expired" and "Overdue" are read off the dates: a stored
 * one would be wrong the morning after nobody updated it. Only a quote with no
 * date has "expired" stored, because somebody has to say so.
 */

export const QUOTE_STATUSES = [
  "draft",
  "sent",
  "expired",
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

/** How far along each status is. The three ways a quote can end are equally
 * far, so going from one to another undoes the first. */
const RANK: Record<QuoteStatus | InvoiceStatus, number> = {
  draft: 0,
  sent: 1,
  expired: 2,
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

type DatedQuote = { status: QuoteStatus; validUntil?: number };

/** A quote still waiting on the customer after its last day reads as expired. */
export function quoteStanding(quote: DatedQuote, now: number): QuoteStatus {
  return quote.status === "sent" &&
    quote.validUntil !== undefined &&
    dayOf(quote.validUntil) < dayOf(now)
    ? "expired"
    : quote.status;
}

/** A quote the customer can still say yes to, or that can still be sent. One
 * with no last day stays open. */
export function isQuoteOpen(quote: DatedQuote, now: number): boolean {
  return (
    (quote.status === "draft" || quote.status === "sent") &&
    (quote.validUntil === undefined || dayOf(quote.validUntil) >= dayOf(now))
  );
}

/** Whether a person may set it to Expired. A date does that by itself, and one
 * that was never sent, or was answered, has nothing to expire. */
export function canMarkExpired({ status, validUntil }: DatedQuote): boolean {
  return (
    validUntil === undefined && (status === "sent" || status === "expired")
  );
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

/** Whether it has gone to the customer and stands. */
export const isBilled = (status: InvoiceStatus): boolean =>
  status === "sent" || status === "paid";

/** How many days past its due date something is, in the shop's days. */
export function daysLate(dueAt: number, now: number): number {
  const start = (ms: number) => dayToInstant(dayOf(ms)) as number;
  // Rounded: a day the clocks change on is not 24 hours.
  return Math.round((start(now) - start(dueAt)) / (24 * 60 * 60 * 1000));
}

/** How late an overdue invoice is, in days. */
export const LATENESS = [
  { value: "1-30", label: "1 to 30 days", from: 1, to: 30 },
  { value: "31-60", label: "31 to 60 days", from: 31, to: 60 },
  { value: "61-", label: "61 days or more", from: 61, to: Infinity },
] as const;
export type Lateness = (typeof LATENESS)[number]["value"];

/** How a bill that is still owed is doing. */
export type InvoiceAge = "not_due" | Lateness;

/** Which of those an invoice is, by the same rule that calls it overdue. Null
 * for one that is not owed. */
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
  const late = daysLate(invoice.dueAt, now);
  return LATENESS.find(({ to }) => late <= to)?.value ?? null;
}
/** How long a quote's price holds when nobody picks a date. */
export const QUOTE_VALID_DAYS = 7;

export function defaultValidUntil(issuedAt: number): number {
  return dayToInstant(addDays(dayOf(issuedAt), QUOTE_VALID_DAYS)) as number;
}

/** Why a save was refused. The page looks for it, to know that it was told. */
export const acceptedMeanwhile = (noun: string) =>
  `Someone else has just set this ${noun} to Accepted, so your changes would replace what the customer agreed to. If you still want to make them, save again.`;

/** Said by the box and by the server, so the two cannot drift apart. */
export const validUntilMessage = (noun: "quote" | "proposal") =>
  `A ${noun} cannot expire before its ${noun} date. Pick that day or a later one.`;
