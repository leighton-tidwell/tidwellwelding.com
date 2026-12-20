import type { Doc } from "../_generated/dataModel";
import { computeInvoiceTotals, type InvoiceTotals } from "../invoiceMath";
import type { Access } from "./access";

/**
 * The one place that decides whether a caller sees invoice money outside the
 * invoice editor: null without financials.read, the totals otherwise.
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
