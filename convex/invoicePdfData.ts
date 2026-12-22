import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type QueryCtx,
} from "./_generated/server";
import { requireAccess } from "./lib/access";
import { addressee, jobOf } from "./lib/customers";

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
    return {
      previousStorageId: invoice.pdfStorageId,
      input: {
        kind: "invoice" as const,
        ...(await sharedInput(ctx, invoice, "invoice")),
        dueAt: invoice.dueAt,
        paymentsCents: invoice.paymentsCents,
        paid: invoice.status === "paid",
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
    return {
      previousStorageId: quote.pdfStorageId,
      input: {
        kind: "quote" as const,
        ...(await sharedInput(ctx, quote, "job")),
        validUntil: quote.validUntil,
        paymentsCents: 0,
      },
    };
  },
});

/** Point the document at the new file and delete the one it replaces. */
export const attachPdf = internalMutation({
  args: {
    id: v.union(v.id("invoices"), v.id("shopQuotes")),
    storageId: v.id("_storage"),
    previousStorageId: v.optional(v.id("_storage")),
  },
  returns: v.null(),
  handler: async (ctx, { id, storageId, previousStorageId }) => {
    await ctx.db.patch(id, { pdfStorageId: storageId, updatedAt: Date.now() });
    if (previousStorageId && previousStorageId !== storageId) {
      await ctx.storage.delete(previousStorageId);
    }
    return null;
  },
});
