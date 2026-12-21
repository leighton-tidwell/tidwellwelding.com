import type { Doc } from "./_generated/dataModel";
import { addDays, dayOf, dayToInstant, requireDate } from "./lib/dates";

/**
 * What an invoice's PDF calls itself. Kept out of invoicePdf.tsx because that
 * file runs in the Node runtime, and the query that reads the invoice cannot
 * import from it.
 */
export type InvoiceDocumentKind = "invoice" | "quote";

/**
 * A draft has not gone to the customer, so it is still a price being offered
 * and prints as a quote. Sent, paid and void invoices print as invoices.
 */
export function documentKindFor(
  status: Doc<"invoices">["status"],
): InvoiceDocumentKind {
  return status === "draft" ? "quote" : "invoice";
}

/** How long a quote's price holds when nobody picks a date. */
export const QUOTE_VALID_DAYS = 7;

/** Said by the box and by the server, so the two cannot drift apart. */
export const QUOTE_PAST_MESSAGE =
  "A quote cannot expire in the past. Pick today or a later date.";

/**
 * The day a quote's price holds until when nobody picks one, as "YYYY-MM-DD":
 * a week after the invoice's Issued date, the one the editor shows. A draft
 * older than that would default to a day already gone, so it gets a week from
 * today instead.
 */
export function defaultQuoteValidDay(issuedAt: number, now: number): string {
  const today = dayOf(now);
  const fromIssued = addDays(dayOf(issuedAt), QUOTE_VALID_DAYS);
  return fromIssued >= today ? fromIssued : addDays(today, QUOTE_VALID_DAYS);
}

/**
 * The date a quote prints as VALID UNTIL: the one picked next to the download
 * button, or the default when none was sent. A picked date that is not a real
 * one, or has already passed, is refused rather than quietly replaced, so the
 * PDF never carries a date nobody chose.
 */
export function quoteValidUntil(
  requested: number | undefined,
  issuedAt: number,
  now: number,
): number {
  if (requested === undefined) {
    return dayToInstant(defaultQuoteValidDay(issuedAt, now)) as number;
  }
  return requireDate(requested, "Quote valid until", {
    notBefore: { at: now, message: QUOTE_PAST_MESSAGE },
  });
}
