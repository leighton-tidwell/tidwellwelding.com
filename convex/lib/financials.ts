import type { Doc } from "../_generated/dataModel";
import { computeInvoiceTotals, type InvoiceTotals } from "../invoiceMath";
import type { Access } from "./access";

/** What the price of a quote or an invoice is worked out from. */
export type PricedFields = Pick<
  Doc<"invoices">,
  "lineItems" | "discountCents" | "taxRateBasisPoints"
>;

/** What a quote or an invoice comes to. Always worked out from the lines, on
 * the server. A quote has had nothing paid against it. */
export function totalsFor(
  document: PricedFields & {
    paymentsCents?: number;
    status?: string;
    milestone?: { taxCents: number };
  },
): InvoiceTotals {
  return computeInvoiceTotals({
    lines: document.lineItems,
    discountCents: document.discountCents,
    taxRateBasisPoints: document.taxRateBasisPoints,
    fixedTaxCents: document.milestone?.taxCents,
    paymentsCents: document.paymentsCents ?? 0,
    paid: document.status === "paid",
  });
}

/**
 * The one place that decides whether a caller sees money outside the quote
 * and invoice editors: null without financials.read, the totals otherwise.
 */
export function amountsFor(
  access: Pick<Access, "permissions">,
  document: Parameters<typeof totalsFor>[0],
): InvoiceTotals | null {
  if (!access.permissions.has("financials.read")) return null;
  return totalsFor(document);
}
