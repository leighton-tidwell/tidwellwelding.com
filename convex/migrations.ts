import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";

/**
 * One-off: strip the payment terms invoices stored before #66 (#67).
 *
 * How to run it, and when the schema change may follow: docs/convex.md. It
 * walks the table in batches, scheduling itself for the next one so no single
 * transaction gets large, and is safe to run again: rows without terms are
 * left alone. The last batch logs "dropInvoiceTerms: done".
 */
export const dropInvoiceTerms = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, { cursor = null, batchSize = 100 }) => {
    // Zero or a fraction would page forever without reaching the end.
    if (!Number.isInteger(batchSize) || batchSize < 1) {
      throw new Error("batchSize must be a whole number, 1 or more");
    }
    const page = await ctx.db
      .query("invoices")
      .paginate({ cursor, numItems: batchSize });

    let cleared = 0;
    for (const invoice of page.page) {
      if (invoice.terms === undefined) continue;
      // Patching a field to undefined removes it from the document.
      await ctx.db.patch(invoice._id, { terms: undefined });
      cleared++;
    }
    console.log(`dropInvoiceTerms: cleared ${cleared} of ${page.page.length}`);

    if (page.isDone) {
      console.log("dropInvoiceTerms: done");
      return;
    }
    await ctx.scheduler.runAfter(0, internal.migrations.dropInvoiceTerms, {
      cursor: page.continueCursor,
      batchSize,
    });
  },
});
