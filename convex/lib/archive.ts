import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import type { Access } from "./access";
import { shownName } from "./names";
import { ARCHIVE_NEEDS, type ArchiveKind } from "./permissions";
import { reasonValidator } from "./reason";

/**
 * Records are archived, not deleted: the row stays and its number is never
 * used again, but every list, total and picker leaves it out until somebody
 * restores it. A void invoice is left out the same way. A customer or a job
 * goes with everything on it (lib/archiveAll.ts). Customers have their own
 * active/archived status, and people are deactivated.
 */

export const archiveFields = {
  archivedAt: v.optional(v.number()),
  archivedBy: v.optional(v.id("adminUsers")),
  /** Shared by a customer or a job and everything archived with it, so that
   * restoring it brings back those and nothing archived on its own before. */
  archiveBatch: v.optional(v.string()),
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

/** What a list says about a record that is put away. */
export const putAwayValidator = v.object({
  /** Null for a customer from before it was written down. */
  at: v.union(v.number(), v.null()),
  /** Null when nobody knows, or the account is gone. */
  by: v.union(v.string(), v.null()),
  /** Null for one from before a reason was asked for. */
  reason: v.union(reasonValidator, v.null()),
});
export type PutAway = typeof putAwayValidator.type;

/** When a record was archived, by whom and why: the newest such row of its
 * History (convex/history.ts). Undefined for a live one. */
export async function putAway(
  ctx: Pick<QueryCtx, "db">,
  kind: ArchiveKind,
  record: { _id: string; archivedAt?: number; status?: string },
): Promise<PutAway | undefined> {
  if (!isArchived(record) && record.status !== "archived") return undefined;
  const row = await ctx.db
    .query("auditLog")
    .withIndex("by_record", (q) => q.eq("recordId", record._id))
    .order("desc")
    .filter((q) => q.eq(q.field("action"), `${kind}.archive`))
    .first();
  const by = row?.actorId && (await ctx.db.get(row.actorId));
  return {
    at: row?.at ?? record.archivedAt ?? null,
    by: by ? shownName(by) : null,
    reason: row?.reason ?? null,
  };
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

/** Money came in on it. It stays in sight, whatever its status says now. */
export function hasPayment(
  invoice: Pick<Doc<"invoices">, "status" | "paymentsCents">,
): boolean {
  return invoice.status === "paid" || invoice.paymentsCents > 0;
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

/** The live invoice among `others` for the same work: one that bills the goods
 * on the same packing slip, or the same quote. Two invoices each made from a
 * slip are compared by slip only, since one quote can ship in parts. An invoice
 * made from the quote bills all of it, whatever slips were made from it. A
 * proposal is billed by milestone, each once. */
export function alreadyBilledBy(
  bill: Billed,
  others: readonly Doc<"invoices">[],
): {
  invoice: Doc<"invoices">;
  what: "packing slip" | "quote" | "milestone";
} | null {
  for (const other of others) {
    if (!isLive(other)) continue;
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
    if (what) return { invoice: other, what };
  }
  return null;
}

/** Refuse a second live invoice for the same work. `except` is the invoice
 * being brought back. */
export async function assertNotBilledTwice(
  ctx: Pick<QueryCtx, "db">,
  bill: Billed,
  except?: Id<"invoices">,
): Promise<void> {
  const invoices = await ctx.db
    .query("invoices")
    .withIndex("by_customer", (q) => q.eq("customerId", bill.customerId))
    .collect();
  const clash = alreadyBilledBy(
    bill,
    invoices.filter((other) => other._id !== except),
  );
  if (clash) {
    throw new ConvexError(
      `Invoice ${clash.invoice.number} already bills the same ${clash.what}. Void or archive it first.`,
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

/** A request counts as quoted while a quote answers it. Archive that quote and
 * the request is waiting for one again. */
export function requestStanding(
  row: Doc<"quoteRequests">,
  hasQuote: boolean,
): string {
  return row.status === "quoted" && !hasQuote ? "new" : row.status;
}
