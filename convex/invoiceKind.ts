import type { Doc } from "./_generated/dataModel";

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

/**
 * The date a quote prints as VALID UNTIL: the one picked next to the download
 * button, or a week from now when none was picked.
 */
export function quoteValidUntil(
  requested: number | undefined,
  now: number,
): number {
  if (requested !== undefined && Number.isFinite(requested)) return requested;
  return now + QUOTE_VALID_DAYS * 24 * 60 * 60 * 1000;
}
