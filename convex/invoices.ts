import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import { formatMoney } from "./invoiceMath";
import { requireAccess } from "./lib/access";
import {
  assertActiveCustomer,
  assertNotArchived,
  assertNotBilledTwice,
  assertNotVoid,
  isArchived,
  isLive,
  liveInvoiceOf,
  liveInvoicesOf,
  seesArchived,
} from "./lib/archive";
import { writeAudit } from "./lib/audit";
import { assertSeen, assertStatusSeen, keysOf } from "./lib/boxes";
import {
  addressee,
  customerName,
  jobOf,
  loadCustomer,
  optionalText,
} from "./lib/customers";
import {
  addDays,
  dayOf,
  dayToInstant,
  requireDate,
  sameDay,
} from "./lib/dates";
import { nextNumber } from "./lib/documentNumbers";
import {
  invoiceStatusValidator,
  statusNeedsReason,
} from "./lib/documentStatus";
import { totalsFor } from "./lib/financials";
import {
  advanceJob,
  canEditMoney,
  loadVisibleJob,
  requireJobScope,
} from "./lib/jobs";
import {
  assertPricing,
  DEFAULT_TAX_BASIS_POINTS,
  LINE_UNITS,
  type LineItem,
  lineItemValidator,
} from "./lib/lineItems";
import { linesToStore } from "./lib/mergeLines";
import { assertMilestoneStillFits, milestoneBill } from "./lib/milestones";
import { quoteNoun } from "./lib/proposals";
import { putAway } from "./lib/putAway";
import { inRange, QUANTITY_LIMITS } from "./lib/quantity";
import {
  refuseUnusedReason,
  requireReason,
  TAKES_NO_REASON,
} from "./lib/reason";
import { assertNoteFits, INVOICE_NOTES } from "./noteLines";

/** Start a draft invoice. Eric bills due-on-receipt, so the due date starts as
 * the invoice date. He can move it before generating the PDF. Every way to make
 * one goes through here, so this is where its History starts. */
async function insertInvoice(
  ctx: MutationCtx,
  actorId: Id<"adminUsers">,
  fields: { customerId: Id<"customers"> } & Partial<
    Pick<
      Doc<"invoices">,
      | "jobId"
      | "shopQuoteId"
      | "milestone"
      | "packingSlipIds"
      | "fromPackingSlipId"
      | "customerPo"
      | "issuedAt"
      | "dueAt"
      | "lineItems"
      | "discountCents"
      | "taxRateBasisPoints"
    >
  >,
): Promise<Id<"invoices">> {
  const now = Date.now();
  const issuedAt = fields.issuedAt ?? now;
  const id = await ctx.db.insert("invoices", {
    lineItems: [],
    discountCents: 0,
    taxRateBasisPoints: DEFAULT_TAX_BASIS_POINTS,
    dueAt: issuedAt,
    ...fields,
    number: await nextNumber(ctx, "invoices", issuedAt),
    status: "draft",
    issuedAt,
    paymentsCents: 0,
    createdAt: now,
    updatedAt: now,
  });
  await writeAudit(ctx, {
    actorId,
    action: "invoice.create",
    recordId: id,
    after: madeFrom(fields),
  });
  return id;
}

/** What a new invoice bills. One from a packing slip can name a quote too. */
function madeFrom(
  invoice: Pick<
    Doc<"invoices">,
    "fromPackingSlipId" | "milestone" | "shopQuoteId"
  >,
) {
  if (invoice.fromPackingSlipId) return "slip";
  if (invoice.milestone) return "milestone";
  return invoice.shopQuoteId ? "quote" : undefined;
}

/** Start an invoice from nothing: for a customer, or on a job, which already
 * says who the customer is. */
export const create = mutation({
  args: {
    token: v.string(),
    for: v.union(
      v.object({ customerId: v.id("customers") }),
      v.object({ jobId: v.id("jobs") }),
    ),
    issuedAt: v.optional(v.number()),
  },
  returns: v.id("invoices"),
  handler: async (ctx, { token, for: target, issuedAt }) => {
    const { user } = await requireAccess(ctx, token, "financials.write");
    if (issuedAt !== undefined) requireDate(issuedAt, "Invoice date");
    if ("jobId" in target) {
      const job = await loadVisibleJob(ctx, token, target.jobId);
      return await insertInvoice(ctx, user._id, {
        customerId: job.customerId,
        jobId: job._id,
        issuedAt,
      });
    }
    assertActiveCustomer(await loadCustomer(ctx, target.customerId));
    return await insertInvoice(ctx, user._id, { ...target, issuedAt });
  },
});

/**
 * Bill an agreed quote: its lines, discount, tax rate and customer PO, on the
 * same job. The notes stay behind, since a quote's are about the offer.
 * Billing it means the customer said yes, so any quote not declined is marked
 * accepted. One live invoice per quote: asking again opens the one there is,
 * and only voiding or archiving it makes room for another. One made from a
 * packing slip may bill a part, with no prices yet, so it is not passed off as
 * the quote's own.
 */
export const createFromQuote = mutation({
  args: {
    token: v.string(),
    quoteId: v.id("shopQuotes"),
    /** The total the page showed, so nobody bills an amount they did not see.
     * Tabs from before this don't send it. */
    totalCents: v.optional(v.number()),
  },
  returns: v.id("invoices"),
  handler: async (ctx, { token, quoteId, totalCents }) => {
    const { user } = await requireAccess(ctx, token, "financials.write");
    const quote = await ctx.db.get(quoteId);
    if (!quote) throw new Error("That quote no longer exists");
    await requireJobScope(ctx, token, quote.jobId);
    assertNotArchived(quote, quoteNoun(quote));
    if (quote.proposal) {
      throw new ConvexError(
        "This is a proposal. Bill it one milestone at a time.",
      );
    }
    const live = await liveInvoiceOf(ctx, quoteId);
    if (live?.fromPackingSlipId) {
      throw new ConvexError(
        `Invoice ${live.number} bills what shipped on this quote, not all of it. Void or archive it before billing the whole quote.`,
      );
    }
    if (live) return live._id;
    const job = quote.jobId ? await ctx.db.get(quote.jobId) : null;
    if (job) assertNotArchived(job, "job");
    if (quote.status === "declined") {
      throw new ConvexError(
        "The customer declined this quote. Mark it accepted before billing it.",
      );
    }
    if (totalCents !== undefined) {
      // What it refuses names the price.
      await requireAccess(ctx, token, "financials.read");
      const saved = totalsFor(quote).totalCents;
      if (totalCents !== saved) {
        throw new ConvexError(
          `Invoice not made. The saved total is ${formatMoney(saved)}, not the one your page showed. Check the total, then press Make invoice again.`,
        );
      }
    }
    await loadCustomer(ctx, quote.customerId);

    const id = await insertInvoice(ctx, user._id, {
      customerId: quote.customerId,
      jobId: quote.jobId,
      shopQuoteId: quoteId,
      customerPo: quote.customerPo,
      lineItems: quote.lineItems,
      discountCents: quote.discountCents,
      taxRateBasisPoints: quote.taxRateBasisPoints,
    });
    if (quote.status !== "accepted") {
      await ctx.db.patch(quoteId, {
        status: "accepted",
        updatedAt: Date.now(),
      });
      await writeAudit(ctx, {
        actorId: user._id,
        action: "quote.status",
        recordId: quoteId,
        before: quote.status,
        after: "accepted",
      });
      await advanceJob(ctx, quote.jobId, ["lead", "quoted"], "won");
    }
    return id;
  },
});

/**
 * Bill one milestone of an accepted proposal, for exactly its share, on the
 * same job. One live invoice per milestone, as for a quote. `cents` is what the
 * screen said the milestone comes to, so nobody bills an amount they did not
 * see.
 */
export const createFromMilestone = mutation({
  args: {
    token: v.string(),
    id: v.id("shopQuotes"),
    milestoneId: v.string(),
    cents: v.number(),
  },
  returns: v.id("invoices"),
  handler: async (ctx, { token, id, milestoneId, cents }) => {
    const { user } = await requireAccess(ctx, token, "financials.write");
    // The answer tells whether `cents` is right, so only who may see money asks.
    await requireAccess(ctx, token, "financials.read");
    const proposal = await ctx.db.get(id);
    if (!proposal) throw new Error("That proposal no longer exists");
    await requireJobScope(ctx, token, proposal.jobId);
    assertNotArchived(proposal, quoteNoun(proposal));
    if (proposal.status !== "accepted") {
      throw new ConvexError(
        "Only an accepted proposal can be billed. Set its status to Accepted first.",
      );
    }
    const job = proposal.jobId ? await ctx.db.get(proposal.jobId) : null;
    if (job) assertNotArchived(job, "job");
    const live = (await liveInvoicesOf(ctx, id)).find(
      ({ milestone }) => milestone?.id === milestoneId,
    );
    if (live) return live._id;
    const bill = milestoneBill(proposal, milestoneId);
    if (bill?.cents !== cents) {
      throw new ConvexError(
        "The milestones have changed. Check the amount, then try again.",
      );
    }
    await loadCustomer(ctx, proposal.customerId);
    const { daysToPay, milestone, lineItems } = bill;
    const issuedAt = Date.now();
    return await insertInvoice(ctx, user._id, {
      customerId: proposal.customerId,
      jobId: proposal.jobId,
      shopQuoteId: id,
      milestone,
      customerPo: proposal.customerPo,
      issuedAt,
      dueAt: dayToInstant(addDays(dayOf(issuedAt), daysToPay)) ?? undefined,
      lineItems,
      taxRateBasisPoints: proposal.taxRateBasisPoints,
    });
  },
});

/** The slip an invoice was made from, or null. An invoice from before it kept
 * that is still named by its slip, which is older than the invoice; a slip made
 * from the invoice is newer. */
async function sourceSlip(
  ctx: Pick<QueryCtx, "db">,
  invoice: Doc<"invoices">,
): Promise<Id<"packingSlips"> | null> {
  if (invoice.fromPackingSlipId) return invoice.fromPackingSlipId;
  const slips = await ctx.db
    .query("packingSlips")
    .withIndex("by_invoice", (q) => q.eq("invoiceId", invoice._id))
    .collect();
  const source = slips.find((s) => s._creationTime < invoice._creationTime);
  return source?._id ?? null;
}

/** Bill what shipped: the slip's customer, PO and lines, rates left at zero
 * for Eric to fill in. The slip then points at this invoice so it can't be
 * billed twice. Once that invoice is voided or archived the slip can be billed
 * again; both then name the slip, and the quote when there is one, so only one
 * of them can be live. */
export const createFromPackingSlip = mutation({
  args: { token: v.string(), packingSlipId: v.id("packingSlips") },
  returns: v.id("invoices"),
  handler: async (ctx, args) => {
    const { user } = await requireAccess(ctx, args.token, "financials.write");
    const slip = await ctx.db.get(args.packingSlipId);
    if (!slip) throw new Error("That packing slip no longer exists");
    if (slip.jobId) await requireJobScope(ctx, args.token, slip.jobId);
    // On no job, only people who see every packing slip can open it.
    else await requireAccess(ctx, args.token, "jobs.read.all");
    assertNotArchived(slip, "packing slip");
    const job = slip.jobId ? await ctx.db.get(slip.jobId) : null;
    if (job) assertNotArchived(job, "job");
    const billed = slip.invoiceId ? await ctx.db.get(slip.invoiceId) : null;
    if (billed && isLive(billed)) {
      throw new ConvexError(
        `Invoice ${billed.number} already bills this packing slip.`,
      );
    }
    await loadCustomer(ctx, slip.customerId);
    const source = billed && (await sourceSlip(ctx, billed));
    const bill = {
      customerId: slip.customerId,
      shopQuoteId: billed?.shopQuoteId,
      fromPackingSlipId: slip._id,
      // A slip made from an invoice that itself billed a slip holds the same
      // goods as that one, so billing either bills both.
      packingSlipIds: [
        ...new Set([
          ...(source ? [source, ...(billed?.packingSlipIds ?? [])] : []),
          slip._id,
        ]),
      ],
    };
    await assertNotBilledTwice(ctx, bill);
    // One saved before quantities had a limit. The page numbers its lines the
    // same way.
    const wrong = slip.lineItems.findIndex(({ qty }) => !inRange(qty));
    if (wrong !== -1) {
      throw new ConvexError(
        `Invoice not made. The quantity on line ${wrong + 1} can't be used. It must be 0, or ${QUANTITY_LIMITS}. Someone who can edit this packing slip has to correct it first.`,
      );
    }
    if (billed) {
      await ctx.db.patch(billed._id, {
        fromPackingSlipId: source ?? undefined,
        packingSlipIds: [
          ...new Set([
            ...(billed.packingSlipIds ?? []),
            ...bill.packingSlipIds,
          ]),
        ],
      });
    }

    const id = await insertInvoice(ctx, user._id, {
      ...bill,
      jobId: slip.jobId,
      customerPo: slip.customerPo,
      lineItems: slip.lineItems.map((line) => ({
        qty: line.qty,
        unit: LINE_UNITS.find((u) => u === line.unit.toLowerCase()) ?? "ea",
        description: `${line.partNumber} ${line.description}`.trim(),
        rateCents: 0,
        taxable: true,
      })),
    });
    await ctx.db.patch(slip._id, { invoiceId: id, updatedAt: Date.now() });
    return id;
  },
});

const boxes = {
  customerPo: v.optional(v.string()),
  issuedAt: v.optional(v.number()),
  dueAt: v.optional(v.number()),
  discountCents: v.optional(v.number()),
  taxRateBasisPoints: v.optional(v.number()),
  paymentsCents: v.optional(v.number()),
  notes: v.optional(v.string()),
};

export const update = mutation({
  args: {
    token: v.string(),
    id: v.id("invoices"),
    ...boxes,
    /** What the boxes sent said before they were changed. */
    were: v.optional(v.object(boxes)),
    lineItems: v.optional(v.array(lineItemValidator)),
    /** The lines as they were before they were changed. */
    linesWere: v.optional(v.array(lineItemValidator)),
    /** Needed when the amount paid goes down. */
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireAccess(ctx, args.token, "financials.write");
    // What it refuses can name the price.
    await requireAccess(ctx, args.token, "financials.read");
    const existing = await ctx.db.get(args.id);
    if (!existing) throw new Error("That invoice no longer exists");
    await requireJobScope(ctx, args.token, existing.jobId);
    assertNotArchived(existing, "invoice");
    assertNotVoid(existing);
    if (
      existing.milestone &&
      (args.lineItems ?? args.discountCents ?? args.taxRateBasisPoints) !==
        undefined
    ) {
      throw new ConvexError(
        "This invoice bills a proposal milestone, so its price can't be changed. Bill extra work on a new invoice.",
      );
    }

    assertPricing(args);
    assertNoteFits(args.notes, INVOICE_NOTES, "invoice");
    assertSeen(keysOf(boxes), existing, args, args.were);
    // A date is checked when it changes. The editor sends back what it was
    // given, and an invoice saved before these rules must still save.
    const issuedChanged =
      args.issuedAt !== undefined && !sameDay(args.issuedAt, existing.issuedAt);
    const dueChanged =
      args.dueAt !== undefined && !sameDay(args.dueAt, existing.dueAt);
    const issuedAt = issuedChanged
      ? requireDate(args.issuedAt as number, "Invoice date")
      : existing.issuedAt;
    // Moving either date can put the due date before the invoice date.
    const dueAt = args.dueAt ?? existing.dueAt;
    if ((issuedChanged || dueChanged) && dueAt !== undefined) {
      requireDate(dueAt, "Due date", {
        notBefore: {
          at: issuedAt,
          message: "The due date cannot be before the invoice date.",
        },
      });
    }

    const {
      token: _token,
      id,
      customerPo,
      linesWere,
      were: _were,
      reason,
      ...rest
    } = args;
    // Convex reads undefined as "remove", so only what was sent goes in.
    const changes = Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value !== undefined),
    );
    if (args.lineItems) {
      changes.lineItems = linesToStore(
        existing.lineItems,
        args.lineItems,
        linesWere,
      );
      // Two people's lines can come to too much together.
      assertPricing({ lineItems: changes.lineItems as LineItem[] });
    }
    // Paid means the whole total came in, so more work added to a paid invoice
    // would look paid for too.
    if (
      existing.status === "paid" &&
      totalsFor({ ...existing, ...changes }).totalCents !==
        totalsFor(existing).totalCents
    ) {
      throw new ConvexError(
        "This invoice is paid, so its total can't change. Set its status back to Sent first, or bill the extra work on a new invoice.",
      );
    }
    const paidWas = existing.paymentsCents;
    const paid = args.paymentsCents ?? paidWas;
    const why =
      paid < paidWas
        ? requireReason(reason, "the amount paid went down")
        : undefined;
    if (why === undefined) refuseUnusedReason(reason, TAKES_NO_REASON);
    await ctx.db.patch(id, {
      ...changes,
      ...(customerPo === undefined
        ? {}
        : { customerPo: optionalText(customerPo) }),
      updatedAt: Date.now(),
    });
    if (paid !== paidWas) {
      await writeAudit(ctx, {
        actorId: user._id,
        action: "invoice.payments",
        recordId: id,
        before: paidWas,
        after: paid,
        reason: why,
      });
    }
  },
});

export const setStatus = mutation({
  args: {
    token: v.string(),
    id: v.id("invoices"),
    status: invoiceStatusValidator,
    /** What the page showed as saved. Tabs from before this don't send it. */
    was: v.optional(invoiceStatusValidator),
    /** The total the page showed. Paid means all of it, so it is not taken for
     * another one. Tabs from before this don't send it. */
    totalCents: v.optional(v.number()),
    /** Needed when statusNeedsReason says so. Tabs from before it was asked
     * for don't send it, and are refused. */
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { user } = await requireAccess(ctx, args.token, "financials.write");
    // What it refuses can name the price.
    await requireAccess(ctx, args.token, "financials.read");
    const existing = await ctx.db.get(args.id);
    if (!existing) throw new Error("That invoice no longer exists");
    await requireJobScope(ctx, args.token, existing.jobId);
    assertNotArchived(existing, "invoice");
    if (existing.status === args.status) return refuseUnusedReason(args.reason);
    assertStatusSeen(existing.status, args.was);
    const { totalCents } = totalsFor(existing);
    if (
      args.status === "paid" &&
      (args.totalCents ?? totalCents) !== totalCents
    ) {
      throw new ConvexError(
        `Status not changed. Someone else has just changed the total to ${formatMoney(totalCents)}. Check it, then press Update status again.`,
      );
    }
    if (existing.status === "void" && args.status !== "void") {
      await assertNotBilledTwice(ctx, existing, existing._id);
      await assertMilestoneStillFits(ctx, existing);
    }
    const why = statusNeedsReason(existing.status, args.status)
      ? requireReason(args.reason, "the status is changing")
      : undefined;
    if (why === undefined) refuseUnusedReason(args.reason, TAKES_NO_REASON);
    await ctx.db.patch(args.id, { status: args.status, updatedAt: Date.now() });
    await writeAudit(ctx, {
      actorId: user._id,
      action: "invoice.status",
      recordId: args.id,
      before: existing.status,
      after: args.status,
      reason: why,
    });
  },
});

/** One read gives the editor everything: the invoice, who it goes to, and
 * totals computed on the server so the browser never decides what is owed. */
export const get = query({
  args: { token: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    const access = await requireAccess(ctx, args.token, "financials.read");
    const id = ctx.db.normalizeId("invoices", args.id);
    const invoice = id && (await ctx.db.get(id));
    if (!invoice) return null;
    const customer = await ctx.db.get(invoice.customerId);
    if (!customer) throw new Error("That invoice's customer no longer exists");
    const job = await jobOf(ctx, invoice);
    const quote = invoice.shopQuoteId
      ? await ctx.db.get(invoice.shopQuoteId)
      : null;
    return {
      ...invoice,
      canEdit: await canEditMoney(ctx, access, invoice),
      job: job ? { _id: job._id, number: job.number, title: job.title } : null,
      sendTo: await addressee(ctx, customer, job, "invoice"),
      quote: quote ? { _id: quote._id, number: quote.number } : null,
      /** The name of the milestone it bills. A void one's may be gone. */
      milestoneName: quote?.proposal?.milestones.find(
        ({ id }) => id === invoice.milestone?.id,
      )?.name,
      totals: totalsFor(invoice),
    };
  },
});

export const list = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const access = await requireAccess(ctx, args.token, "financials.read");
    const withArchived = seesArchived(access, "invoice");
    const invoices = await ctx.db
      .query("invoices")
      .withIndex("by_createdAt")
      .order("desc")
      .collect();
    const rows = [];
    for (const invoice of invoices) {
      if (isArchived(invoice) && !withArchived) continue;
      rows.push({
        ...invoice,
        customerName: customerName(await ctx.db.get(invoice.customerId)),
        jobTitle: (await jobOf(ctx, invoice))?.title ?? null,
        archived: isArchived(invoice),
        putAway: await putAway(ctx, access, "invoice", invoice),
        totals: totalsFor(invoice),
      });
    }
    return rows;
  },
});
