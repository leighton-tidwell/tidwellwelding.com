import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation, type QueryCtx, query } from "./_generated/server";
import { formatMoney } from "./invoiceMath";
import { type Access, requireAccess } from "./lib/access";
import {
  assertNotArchived,
  isArchived,
  liveInvoicesOf,
  seesArchived,
} from "./lib/archive";
import { writeAudit } from "./lib/audit";
import { assertSeen, assertStatusSeen, keysOf } from "./lib/boxes";
import { addressee, customerName, jobOf, optionalText } from "./lib/customers";
import { requireDate, sameDay } from "./lib/dates";
import {
  canMarkExpired,
  quoteStatusValidator,
  statusNeedsReason,
  validUntilMessage,
} from "./lib/documentStatus";
import { totalsFor } from "./lib/financials";
import {
  advanceJob,
  canEditMoney,
  loadVisibleJob,
  requireJobScope,
} from "./lib/jobs";
import { assertPricing, lineItemValidator } from "./lib/lineItems";
import { linesToStore } from "./lib/mergeLines";
import { assertPriceOpen, billingOf } from "./lib/milestones";
import {
  assertCanStandAs,
  proposalValidator,
  quoteNoun,
  scheduleToStore,
  withTerms,
} from "./lib/proposals";
import { termsBoxes } from "./lib/proposalTerms";
import { putAway } from "./lib/putAway";
import {
  refuseUnusedReason,
  requireReason,
  TAKES_NO_REASON,
} from "./lib/reason";
import { readEstimate } from "./lib/requestEstimate";
import { auditSentChange, insertShopQuote } from "./lib/shopQuotes";
import { assertNoteFits, INVOICE_NOTES } from "./noteLines";
import { readProposalDefaults } from "./settings";

/**
 * The shop's own quotes: a price offered for a job, often with a date it
 * holds until. What a visitor sends through the website is a `quoteRequests` row
 * (convex/quotes.ts); this is the answer to it, or a quote with no request
 * behind it at all. An accepted quote becomes an invoice through
 * invoices.createFromQuote, which refuses a proposal.
 *
 * A proposal is a row here too, with `proposal` set: the same price, dates and
 * statuses, its terms, and the milestones it is paid in, each billed through
 * invoices.createFromMilestone. It has its own list, and the quotes' list leaves
 * it out.
 */

export const create = mutation({
  args: { token: v.string(), jobId: v.id("jobs") },
  returns: v.id("shopQuotes"),
  handler: async (ctx, { token, jobId }) => {
    await requireAccess(ctx, token, "financials.write");
    const job = await loadVisibleJob(ctx, token, jobId);
    return await insertShopQuote(ctx, { customerId: job.customerId, jobId });
  },
});

export const createProposal = mutation({
  args: { token: v.string(), jobId: v.id("jobs") },
  returns: v.id("shopQuotes"),
  handler: async (ctx, { token, jobId }) => {
    await requireAccess(ctx, token, "financials.write");
    const job = await loadVisibleJob(ctx, token, jobId);
    // Copied, so changing the defaults never changes what a customer was sent.
    const { terms } = await readProposalDefaults(ctx);
    return await insertShopQuote(ctx, {
      customerId: job.customerId,
      jobId,
      proposal: { splitBy: "percent", milestones: [], terms },
    });
  },
});

const boxes = {
  customerPo: v.optional(v.string()),
  issuedAt: v.optional(v.number()),
  /** Null for no date: a box that is not sent is left as it was. */
  validUntil: v.optional(v.union(v.number(), v.null())),
  discountCents: v.optional(v.number()),
  taxRateBasisPoints: v.optional(v.number()),
  notes: v.optional(v.string()),
};

export const update = mutation({
  args: {
    token: v.string(),
    id: v.id("shopQuotes"),
    ...boxes,
    /** What the boxes sent said before they were changed. */
    were: v.optional(v.object(boxes)),
    lineItems: v.optional(v.array(lineItemValidator)),
    /** The lines as they were before they were changed. */
    linesWere: v.optional(v.array(lineItemValidator)),
    proposal: v.optional(proposalValidator),
    /** The milestones as they were before they were changed. A change without
     * it is refused. */
    proposalWas: v.optional(proposalValidator),
    terms: v.optional(v.object(termsBoxes)),
    /** What the terms boxes sent said before they were changed. A change
     * without it is refused. */
    termsWere: v.optional(v.object(termsBoxes)),
    /** The status the page showed, or for a price typed before the page turned
     * to Accepted, the one it was typed under. Tabs from before this don't send
     * it. */
    was: v.optional(quoteStatusValidator),
  },
  handler: async (ctx, { token, id, ...args }) => {
    const { user } = await requireAccess(ctx, token, "financials.write");
    const existing = await ctx.db.get(id);
    if (!existing) throw new Error("That quote no longer exists");
    await requireJobScope(ctx, token, existing.jobId);
    const noun = quoteNoun(existing);
    assertNotArchived(existing, noun);
    // What it refuses can name the price.
    await requireAccess(ctx, token, "financials.read");
    await assertPriceOpen(ctx, existing, args);
    assertPricing(args);
    assertNoteFits(args.notes, INVOICE_NOTES, noun);
    assertSeen(keysOf(boxes), existing, args, args.were);

    const issuedAt = args.issuedAt ?? existing.issuedAt;
    const validUntil =
      args.validUntil === undefined
        ? existing.validUntil
        : (args.validUntil ?? undefined);
    if (!sameDay(issuedAt, existing.issuedAt)) {
      requireDate(issuedAt, `${noun === "quote" ? "Quote" : "Proposal"} date`);
    }
    // Moving either date can put the last day before the first.
    if (validUntil !== undefined) {
      requireDate(validUntil, "Valid until", {
        notBefore: { at: issuedAt, message: validUntilMessage(noun) },
      });
    }

    const patch: Partial<Doc<"shopQuotes">> = {
      issuedAt,
      validUntil,
      updatedAt: Date.now(),
    };
    // From here on the date says whether it has expired.
    if (validUntil !== undefined && existing.status === "expired") {
      if (args.was !== undefined && args.was !== "expired") {
        throw new ConvexError(
          `Not saved. Someone else has just set this ${noun} to Expired. If you save again, your date decides whether it is Sent or Expired.`,
        );
      }
      patch.status = "sent";
      // Nobody is asked why: the date they saved is the reason.
      await writeAudit(ctx, {
        actorId: user._id,
        action: "quote.status",
        recordId: id,
        before: existing.status,
        after: patch.status,
        reason: "A Valid until date was saved",
      });
    }
    if (args.lineItems !== undefined) {
      patch.lineItems = linesToStore(
        existing.lineItems,
        args.lineItems,
        args.linesWere,
      );
      // Two people's lines can come to too much together.
      assertPricing(patch);
    }
    if (args.discountCents !== undefined)
      patch.discountCents = args.discountCents;
    if (args.taxRateBasisPoints !== undefined)
      patch.taxRateBasisPoints = args.taxRateBasisPoints;
    for (const key of ["customerPo", "notes"] as const) {
      if (args[key] !== undefined) patch[key] = optionalText(args[key]);
    }
    if (args.proposal !== undefined) {
      patch.proposal = scheduleToStore(
        existing.proposal,
        args.proposal,
        args.proposalWas,
      );
    }
    if (args.terms !== undefined) {
      patch.proposal = withTerms(
        patch.proposal ?? existing.proposal,
        args.terms,
        args.termsWere,
      );
    }
    // Here, where the price and the milestones can change together.
    const changed = { ...existing, ...patch };
    assertCanStandAs(changed.status, changed, "Not saved.");
    await ctx.db.patch(id, patch);
    await auditSentChange(ctx, user._id, existing, changed);
  },
});

/** The customer's yes is what wins the job. */
export const setStatus = mutation({
  args: {
    token: v.string(),
    id: v.id("shopQuotes"),
    status: quoteStatusValidator,
    /** What the page showed as saved. Tabs from before this don't send it. */
    was: v.optional(quoteStatusValidator),
    /** The total the page showed. The customer's yes is to that price, so it is
     * not taken for another one. Tabs from before this don't send it. */
    totalCents: v.optional(v.number()),
    /** Needed when statusNeedsReason says so. Tabs from before it was asked
     * for don't send it, and are refused. */
    reason: v.optional(v.string()),
  },
  handler: async (ctx, { token, id, status, was, totalCents, reason }) => {
    const { user } = await requireAccess(ctx, token, "financials.write");
    const quote = await ctx.db.get(id);
    if (!quote) throw new Error("That quote no longer exists");
    await requireJobScope(ctx, token, quote.jobId);
    const noun = quoteNoun(quote);
    assertNotArchived(quote, noun);
    // What it refuses can name the price.
    await requireAccess(ctx, token, "financials.read");
    if (quote.status === status) return refuseUnusedReason(reason);
    assertStatusSeen(quote.status, was);
    const saved = totalsFor(quote).totalCents;
    if (status === "accepted" && (totalCents ?? saved) !== saved) {
      // Not always somebody else's change: a price typed beside a new date on
      // an expired quote is not saved before the status.
      throw new ConvexError(
        `Status not changed. The saved total is ${formatMoney(saved)}, not the one your page showed. Save any changes of your own, check the total, then press Update status again.`,
      );
    }
    if (quote.proposal && (await liveInvoicesOf(ctx, id)).length > 0) {
      throw new ConvexError(
        "Status not changed. A milestone has an invoice. Void or archive its invoices before changing the status.",
      );
    }
    if (status === "expired" && !canMarkExpired(quote)) {
      throw new ConvexError(
        `Status not changed. Only a sent ${noun} with no Valid until date can be set to Expired. One with a date expires by itself.`,
      );
    }
    assertCanStandAs(status, quote, "Status not changed.");
    const why = statusNeedsReason(quote.status, status)
      ? requireReason(reason, "the status is changing")
      : undefined;
    if (why === undefined) refuseUnusedReason(reason, TAKES_NO_REASON);
    await ctx.db.patch(id, { status, updatedAt: Date.now() });
    await writeAudit(ctx, {
      actorId: user._id,
      action: "quote.status",
      recordId: id,
      before: quote.status,
      after: status,
      reason: why,
    });
    if (status === "accepted") {
      await advanceJob(ctx, quote.jobId, ["lead", "quoted"], "won");
    }
  },
});

/** Everything the quote editor shows, in one read. */
export const get = query({
  args: { token: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    const access = await requireAccess(ctx, args.token, "financials.read");
    const id = ctx.db.normalizeId("shopQuotes", args.id);
    const quote = id && (await ctx.db.get(id));
    if (!quote) return null;
    const customer = await ctx.db.get(quote.customerId);
    if (!customer) throw new Error("That quote's customer no longer exists");
    const job = await jobOf(ctx, quote);
    const request =
      quote.requestId && access.permissions.has("quotes.inbox")
        ? await ctx.db.get(quote.requestId)
        : null;
    const estimate = readEstimate(request?.estimate);
    const invoices = await liveInvoicesOf(ctx, quote._id);
    const invoice = quote.proposal ? undefined : invoices[0];
    return {
      ...quote,
      canEdit: await canEditMoney(ctx, access, quote),
      /** For a milestone that is added. Here because whoever writes proposals
       * may not open the shop's settings. */
      defaultDaysToPay: quote.proposal
        ? (await readProposalDefaults(ctx)).daysToPay
        : undefined,
      customerName: customerName(customer),
      job: job ? { _id: job._id, number: job.number, title: job.title } : null,
      sendTo: await addressee(ctx, customer, job, "job"),
      request: request
        ? {
            _id: request._id,
            requestId: request.requestId,
            // The model's own range and what it would still ask, to check the
            // price against. Never copied onto the quote.
            estimate: estimate
              ? {
                  dollarsLow: estimate.dollarsLow,
                  dollarsHigh: estimate.dollarsHigh,
                  questions: estimate.questions,
                }
              : null,
          }
        : null,
      // One made from a packing slip may bill only a part of the quote.
      invoice:
        invoice && !invoice.fromPackingSlipId
          ? { _id: invoice._id, number: invoice.number }
          : null,
      /** Null for a quote, which is billed whole. */
      billing: quote.proposal
        ? billingOf(quote.proposal, totalsFor(quote).totalCents, invoices)
        : null,
      totals: totalsFor(quote),
    };
  },
});

async function listed(
  ctx: QueryCtx,
  access: Access,
  noun: "quote" | "proposal",
) {
  const withArchived = seesArchived(access, "quote");
  const quotes = await ctx.db
    .query("shopQuotes")
    .withIndex("by_createdAt")
    .order("desc")
    .collect();
  const rows = [];
  for (const quote of quotes) {
    if (quoteNoun(quote) !== noun) continue;
    if (isArchived(quote) && !withArchived) continue;
    const customer = await ctx.db.get(quote.customerId);
    const job = await jobOf(ctx, quote);
    rows.push({
      _id: quote._id,
      number: quote.number,
      status: quote.status,
      archived: isArchived(quote),
      putAway: await putAway(ctx, access, "quote", quote),
      issuedAt: quote.issuedAt,
      validUntil: quote.validUntil,
      customerId: quote.customerId,
      customerName: customerName(customer),
      customerPo: quote.customerPo ?? null,
      jobTitle: job?.title ?? null,
      totals: totalsFor(quote),
    });
  }
  return rows;
}

export const list = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const access = await requireAccess(ctx, token, "financials.read");
    return await listed(ctx, access, "quote");
  },
});

export const listProposals = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const access = await requireAccess(ctx, token, "financials.read");
    return await listed(ctx, access, "proposal");
  },
});
