import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { Access } from "./access";
import { ARCHIVE_NEEDS, type ArchiveKind } from "./permissions";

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

/** A record archive.set can put away. */
export const archivableValidator = v.union(
  v.object({ kind: v.literal("request"), id: v.id("quoteRequests") }),
  v.object({ kind: v.literal("job"), id: v.id("jobs") }),
  v.object({ kind: v.literal("quote"), id: v.id("shopQuotes") }),
  v.object({ kind: v.literal("invoice"), id: v.id("invoices") }),
  v.object({ kind: v.literal("slip"), id: v.id("packingSlips") }),
);
export type ArchivableRef = typeof archivableValidator.type;
export type ArchivableId = ArchivableRef["id"];

export function isArchived(record: { archivedAt?: number }): boolean {
  return record.archivedAt !== undefined;
}

/** May this caller find archived records of a kind in its list? The rest see
 * only live ones, and open an archived one by its own link. */
export function seesArchived(access: Access, kind: ArchiveKind): boolean {
  return access.permissions.has(ARCHIVE_NEEDS[kind]);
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

/** Refuse to work on a voided invoice as if it were still owed. */
export function assertNotVoid(invoice: Doc<"invoices">): void {
  if (invoice.status === "void") {
    throw new ConvexError(
      "That invoice is void. Set its status to Draft before changing it.",
    );
  }
}

/** Refuse to start something new for an archived customer. */
export function assertActiveCustomer(customer: Doc<"customers">): void {
  if (customer.status === "archived") {
    throw new ConvexError("That customer is archived. Restore them first.");
  }
}

/** The invoices that bill a quote now: in full, for what shipped, or each for a
 * milestone of a proposal. Voiding or archiving one makes room for another. */
export async function liveInvoicesOf(
  ctx: Pick<QueryCtx, "db">,
  quoteId: Id<"shopQuotes">,
): Promise<Doc<"invoices">[]> {
  const invoices = await ctx.db
    .query("invoices")
    .withIndex("by_shop_quote", (q) => q.eq("shopQuoteId", quoteId))
    .collect();
  return invoices.filter(isLive);
}

/** The first of them, or null. A quote never has two for all of it. */
export async function liveInvoiceOf(
  ctx: Pick<QueryCtx, "db">,
  quoteId: Id<"shopQuotes">,
): Promise<Doc<"invoices"> | null> {
  return (await liveInvoicesOf(ctx, quoteId))[0] ?? null;
}

type Billed = Pick<
  Doc<"invoices">,
  | "customerId"
  | "shopQuoteId"
  | "milestone"
  | "packingSlipIds"
  | "fromPackingSlipId"
>;

/** Refuse a second live invoice for the same work: one that bills the goods on
 * the same packing slip, or the same quote. Two invoices each made from a slip
 * are compared by slip only, since one quote can ship in parts. An invoice made
 * from the quote bills all of it, whatever slips were made from it. A proposal
 * is billed by milestone, each once. `except` is the invoice being brought
 * back. */
export async function assertNotBilledTwice(
  ctx: Pick<QueryCtx, "db">,
  bill: Billed,
  except?: Id<"invoices">,
): Promise<void> {
  const invoices = await ctx.db
    .query("invoices")
    .withIndex("by_customer", (q) => q.eq("customerId", bill.customerId))
    .collect();
  for (const other of invoices) {
    if (other._id === except || !isLive(other)) continue;
    const what = bill.packingSlipIds?.some((id) =>
      other.packingSlipIds?.includes(id),
    )
      ? "packing slip"
      : bill.shopQuoteId &&
          other.shopQuoteId === bill.shopQuoteId &&
          !(bill.fromPackingSlipId && other.fromPackingSlipId) &&
          !(
            bill.milestone &&
            other.milestone &&
            bill.milestone.id !== other.milestone.id
          )
        ? bill.milestone
          ? "milestone"
          : "quote"
        : null;
    if (what) {
      throw new ConvexError(
        `Invoice ${other.number} already bills the same ${what}. Void or archive it first.`,
      );
    }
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
