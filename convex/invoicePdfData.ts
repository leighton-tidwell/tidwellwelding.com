import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { requireAccess } from "./lib/access";
import { assertNotArchived } from "./lib/archive";
import { addressee, jobOf } from "./lib/customers";
import { quoteNoun } from "./lib/proposals";

/**
 * Database access for quote and invoice PDFs. Kept out of invoicePdfAction.ts
 * because that file runs in the Node runtime ("use node"), which may only
 * contain actions.
 */

/** What a quote and an invoice print alike. */
async function sharedInput(
  ctx: QueryCtx,
  document: Doc<"invoices"> | Doc<"shopQuotes">,
  purpose: "invoice" | "job",
) {
  const customer = await ctx.db.get(document.customerId);
  if (!customer) throw new Error("That customer no longer exists");
  const job = await jobOf(ctx, document);
  const to = await addressee(ctx, customer, job, purpose);
  return {
    number: document.number,
    issuedAt: document.issuedAt,
    customerPo: document.customerPo,
    job: job ? { number: job.number, title: job.title } : undefined,
    customer: {
      name: to.name,
      individual: to.individual,
      contact: to.contact,
      email: to.email,
      phone: to.phone,
      address: to.address,
    },
    lineItems: document.lineItems,
    discountCents: document.discountCents,
    taxRateBasisPoints: document.taxRateBasisPoints,
    notes: document.notes,
  };
}

/** Everything the renderer needs, gathered under the caller's session. */
export const loadInvoice = internalQuery({
  args: { token: v.string(), id: v.id("invoices") },
  handler: async (ctx, { token, id }) => {
    await requireAccess(ctx, token, "financials.read");
    const invoice = await ctx.db.get(id);
    if (!invoice) throw new Error("That invoice no longer exists");
    assertNotArchived(invoice, "invoice");
    return {
      input: {
        kind: "invoice" as const,
        ...(await sharedInput(ctx, invoice, "invoice")),
        fixedTaxCents: invoice.milestone?.taxCents,
        dueAt: invoice.dueAt,
        paymentsCents: invoice.paymentsCents,
        paid: invoice.status === "paid",
        voided: invoice.status === "void",
      },
    };
  },
});

export const loadQuote = internalQuery({
  args: { token: v.string(), id: v.id("shopQuotes") },
  handler: async (ctx, { token, id }) => {
    await requireAccess(ctx, token, "financials.read");
    const quote = await ctx.db.get(id);
    if (!quote) throw new Error("That quote no longer exists");
    assertNotArchived(quote, quoteNoun(quote));
    // The quote PDF has no milestones, so it would leave out half the offer.
    if (quote.proposal) {
      throw new ConvexError("Proposals can't be printed yet.");
    }
    return {
      input: {
        kind: "quote" as const,
        ...(await sharedInput(ctx, quote, "job")),
        validUntil: quote.validUntil,
        paymentsCents: 0,
      },
    };
  },
});
