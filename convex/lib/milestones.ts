import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import {
  milestoneCents,
  type Schedule,
  splitMilestones,
} from "../proposalMath";
import { assertNotArchived, liveInvoicesOf } from "./archive";
import {
  acceptedMeanwhile,
  isBilled,
  type QuoteStatus,
} from "./documentStatus";
import { totalsFor } from "./financials";
import { quoteNoun } from "./proposals";

/** Billing a proposal one milestone at a time. The arithmetic is in
 * proposalMath.ts. */

/** What an invoice for a milestone holds, or null when the proposal has no such
 * milestone. For a proposal that has a price. */
export function milestoneBill(
  { number, proposal, ...price }: Doc<"shopQuotes">,
  milestoneId: string,
) {
  const at =
    proposal?.milestones.findIndex(({ id }) => id === milestoneId) ?? -1;
  const milestone = proposal?.milestones[at];
  if (!milestone) return null;
  const share = splitMilestones(proposal, totalsFor(price))[at];
  if (!share) throw new Error("A milestone has no share");
  const { cents, taxCents, taxedCents, untaxedCents } = share;
  const line = {
    qty: 1,
    unit: "lot" as const,
    description: `${milestone.name}, proposal ${number}`,
  };
  return {
    cents,
    taxedCents,
    milestone: { id: milestoneId, taxCents },
    daysToPay: milestone.daysToPay,
    lineItems: [
      // One line at least, whatever it comes to.
      ...(taxedCents > 0 || untaxedCents === 0
        ? [{ ...line, rateCents: taxedCents, taxable: true }]
        : []),
      ...(untaxedCents > 0
        ? [
            {
              ...line,
              description: `${line.description}${taxedCents > 0 ? " (not taxed)" : ""}`,
              rateCents: untaxedCents,
              taxable: false,
            },
          ]
        : []),
    ],
  };
}

/** Whether the proposal is accepted and still has the milestone an invoice bills,
 * at that price. If not, together its invoices would come to more or less than
 * it. */
export function milestoneFits(
  proposal: Doc<"shopQuotes">,
  invoice: Doc<"invoices">,
): boolean {
  const bill =
    invoice.milestone && proposal.status === "accepted"
      ? milestoneBill(proposal, invoice.milestone.id)
      : null;
  const totals = totalsFor(invoice);
  return (
    bill?.cents === totals.totalCents &&
    bill.milestone.taxCents === totals.taxCents &&
    bill.taxedCents === totals.taxableSubtotalCents
  );
}

/** Refuse to bring back an invoice for a milestone that no longer fits. */
export async function assertMilestoneStillFits(
  ctx: Pick<QueryCtx, "db">,
  invoice: Doc<"invoices">,
): Promise<void> {
  if (!invoice.milestone || !invoice.shopQuoteId) return;
  const proposal = await ctx.db.get(invoice.shopQuoteId);
  if (!proposal) throw new Error("That invoice's proposal no longer exists");
  assertNotArchived(proposal, "proposal");
  if (!milestoneFits(proposal, invoice)) {
    throw new ConvexError(
      "The proposal has changed since this invoice was made. Bill the milestone again.",
    );
  }
}

/** What can still be saved once a milestone has an invoice, or on a page that has
 * not shown the customer's yes. The rest is what they agreed to and pay for, so
 * anything added later is locked too. */
const OPEN_ONCE_AGREED: ReadonlySet<string> = new Set([
  "customerPo",
  "issuedAt",
  "validUntil",
  "notes",
  "were",
  "was",
]);

/** Refuse a change to the price, milestones or terms while an invoice bills one of
 * the milestones, or when the quote was accepted after the page last showed it as
 * something else. A draft invoice counts. Whoever has seen it Accepted can still
 * change them, and tabs from before `was` don't send it. */
export async function assertPriceOpen(
  ctx: Pick<QueryCtx, "db">,
  quote: Doc<"shopQuotes">,
  sent: { was?: QuoteStatus },
): Promise<void> {
  const agreed = Object.entries(sent).some(
    ([key, value]) => value !== undefined && !OPEN_ONCE_AGREED.has(key),
  );
  if (!agreed) return;
  if (quote.proposal && (await liveInvoicesOf(ctx, quote._id)).length > 0) {
    throw new ConvexError(
      "Not saved. A milestone has an invoice, so the price, milestones and terms are locked. Void or archive its invoices to change them.",
    );
  }
  if (quote.status === "accepted" && (sent.was ?? "accepted") !== "accepted") {
    throw new ConvexError(`Not saved. ${acceptedMeanwhile(quoteNoun(quote))}`);
  }
}

/** How far a proposal has been billed and paid, milestone by milestone.
 * `invoices` are its live ones. A draft has not gone to the customer, so it takes
 * its milestone but none of the money, as on the job page. */
export function billingOf(
  schedule: Schedule,
  totalCents: number,
  invoices: Doc<"invoices">[],
) {
  const cents = milestoneCents(schedule, totalCents);
  const milestones = schedule.milestones.map(({ id }, i) => {
    const invoice = invoices.find(({ milestone }) => milestone?.id === id);
    return {
      id,
      cents: cents[i] ?? 0,
      invoice: invoice
        ? {
            _id: invoice._id,
            number: invoice.number,
            status: invoice.status,
            dueAt: invoice.dueAt,
          }
        : null,
    };
  });
  const billed = invoices.filter(({ status }) => isBilled(status));
  const drafts = invoices.filter(({ status }) => status === "draft");
  const comesTo = (some: Doc<"invoices">[]) =>
    some.reduce((sum, invoice) => sum + totalsFor(invoice).totalCents, 0);
  const billedCents = comesTo(billed);
  return {
    milestones,
    billedCents,
    // More than an invoice comes to is a credit, not a payment for the rest.
    paidCents: billed
      .map(totalsFor)
      .reduce((sum, t) => sum + Math.min(t.paymentsCents, t.totalCents), 0),
    leftCents: totalCents - billedCents,
    drafts: { count: drafts.length, cents: comesTo(drafts) },
  };
}
