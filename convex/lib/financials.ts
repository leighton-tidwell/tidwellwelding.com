import type { Doc } from "../_generated/dataModel";
import { computeInvoiceTotals, type InvoiceTotals } from "../invoiceMath";
import type { Access } from "./access";

/**
 * The one place that decides whether a caller sees invoice money. Every query
 * that returns amounts outside the invoice editor goes through it, so gating
 * on `financials.read` is a change to this function and nothing else.
 */
export function invoiceAmountsFor(
  access: Pick<Access, "permissions">,
  invoice: Doc<"invoices">,
): InvoiceTotals | null {
  if (!access.permissions.has("financials.read")) return null;
  return computeInvoiceTotals({
    lines: invoice.lineItems,
    discountCents: invoice.discountCents,
    taxRateBasisPoints: invoice.taxRateBasisPoints,
    paymentsCents: invoice.paymentsCents,
  });
}
