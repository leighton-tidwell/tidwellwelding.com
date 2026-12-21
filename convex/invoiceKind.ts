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
