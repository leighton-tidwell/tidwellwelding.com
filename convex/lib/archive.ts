import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

/**
 * Records are archived, not deleted: the row stays and its number is never
 * used again, but every list, total and picker leaves it out until somebody
 * restores it. A void invoice is left out the same way. Customers have their
 * own active/archived status, and people are deactivated.
 */

export const archiveFields = {
  archivedAt: v.optional(v.number()),
  archivedBy: v.optional(v.id("adminUsers")),
};

export function isArchived(record: { archivedAt?: number }): boolean {
  return record.archivedAt !== undefined;
}

/** Still counts: not archived, and not a voided invoice. */
export function isLive(record: {
  archivedAt?: number;
  status?: string;
}): boolean {
  return !isArchived(record) && record.status !== "void";
}

/** Refuse a change to an archived record, so nothing moves out of sight. */
export function assertNotArchived(
  record: { archivedAt?: number },
  what: string,
): void {
  if (isArchived(record)) {
    throw new ConvexError(`That ${what} is archived. Restore it first.`);
  }
}

/** The invoice that bills a quote now. Voiding or archiving one makes room
 * for another. */
export async function liveInvoiceOf(
  ctx: Pick<QueryCtx, "db">,
  quoteId: Id<"shopQuotes">,
): Promise<Doc<"invoices"> | null> {
  const invoices = await ctx.db
    .query("invoices")
    .withIndex("by_shop_quote", (q) => q.eq("shopQuoteId", quoteId))
    .collect();
  return invoices.find(isLive) ?? null;
}

/** Refuse to bring an invoice back when its quote has been billed again. */
export async function assertQuoteNotBilledAgain(
  ctx: Pick<QueryCtx, "db">,
  invoice: Doc<"invoices">,
): Promise<void> {
  if (!invoice.shopQuoteId) return;
  const live = await liveInvoiceOf(ctx, invoice.shopQuoteId);
  if (live && live._id !== invoice._id) {
    throw new ConvexError(
      `Invoice ${live.number} already bills the same quote. Void or archive it first.`,
    );
  }
}

/** The shop's quote for a request now, or null. There is at most one:
 * adminQuotes.createQuote and archive.set both refuse a second. */
export async function liveQuoteFor(
  ctx: Pick<QueryCtx, "db">,
  requestId: Id<"quoteRequests">,
): Promise<Doc<"shopQuotes"> | null> {
  const quotes = await ctx.db
    .query("shopQuotes")
    .withIndex("by_request", (q) => q.eq("requestId", requestId))
    .collect();
  return quotes.find(isLive) ?? null;
}
