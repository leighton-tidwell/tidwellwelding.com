import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { sameSchedule } from "../proposalMath";
import { writeAudit } from "./audit";
import { nextNumber } from "./documentNumbers";
import { defaultValidUntil } from "./documentStatus";
import { type PricedFields, totalsFor } from "./financials";
import { advanceJob } from "./jobs";
import { assertPricing, DEFAULT_TAX_BASIS_POINTS } from "./lineItems";
import { sameTerms, termsOf } from "./proposalTerms";

/** Start a draft quote on a job, from the job page or from a website request.
 * Pricing the work is what makes a lead a quoted job. */
export async function insertShopQuote(
  ctx: MutationCtx,
  fields: {
    customerId: Id<"customers">;
    jobId: Id<"jobs">;
    requestId?: Id<"quoteRequests">;
    lineItems?: Doc<"shopQuotes">["lineItems"];
    /** Makes it a proposal. */
    proposal?: Doc<"shopQuotes">["proposal"];
  },
): Promise<Id<"shopQuotes">> {
  // Lines made from an estimate and the shop's rate were typed by nobody.
  assertPricing({ lineItems: fields.lineItems });
  const now = Date.now();
  const id = await ctx.db.insert("shopQuotes", {
    lineItems: [],
    ...fields,
    number: await nextNumber(
      ctx,
      fields.proposal ? "proposals" : "shopQuotes",
      now,
    ),
    status: "draft",
    issuedAt: now,
    // A big job is talked over for longer than a week.
    validUntil: fields.proposal ? undefined : defaultValidUntil(now),
    discountCents: 0,
    taxRateBasisPoints: DEFAULT_TAX_BASIS_POINTS,
    createdAt: now,
    updatedAt: now,
  });
  await advanceJob(ctx, fields.jobId, ["lead"], "quoted");
  return id;
}

/** What the customer reads on the lines. A line's id is not on the page. */
const linesText = ({ lineItems }: PricedFields) =>
  JSON.stringify(
    lineItems.map(({ qty, unit, description, rateCents, taxable }) => [
      qty,
      unit,
      description,
      rateCents,
      taxable,
    ]),
  );

/** Whether it has ever been more than a draft: leaving draft, or going back to
 * it, wrote a row. */
async function wasSent(ctx: MutationCtx, { _id, status }: Doc<"shopQuotes">) {
  if (status !== "draft") return true;
  const change = await ctx.db
    .query("auditLog")
    .withIndex("by_record", (q) => q.eq("recordId", _id))
    .filter((q) => q.eq(q.field("action"), "quote.status"))
    .first();
  return change !== null;
}

/** Puts a changed price, milestones or terms in the History of a quote or
 * proposal that has been sent, also while it is a draft again: the customer
 * still has the one from before. One row for each that changed, so each
 * holds only its own before and after. */
export async function auditSentChange(
  ctx: MutationCtx,
  actorId: Id<"adminUsers">,
  was: Doc<"shopQuotes">,
  now: Doc<"shopQuotes">,
): Promise<void> {
  if (!(await wasSent(ctx, was))) return;
  const write = (what: string, before: unknown, after: unknown) =>
    writeAudit(ctx, {
      actorId,
      action: `quote.${what}`,
      recordId: was._id,
      before,
      after,
    });
  // History shows the last one written first, so the price goes last.
  if (was.proposal && now.proposal) {
    const [termsWere, terms] = [termsOf(was.proposal), termsOf(now.proposal)];
    if (!sameTerms(termsWere, terms)) await write("terms", termsWere, terms);
    if (!sameSchedule(was.proposal, now.proposal)) {
      const { terms: _was, ...before } = was.proposal;
      const { terms: _now, ...after } = now.proposal;
      await write("milestones", before, after);
    }
  }
  const [before, after] = [
    totalsFor(was).totalCents,
    totalsFor(now).totalCents,
  ];
  if (before !== after) {
    await write("price", before, after);
    return;
  }
  // The same total can still be made up of something else.
  if (
    was.discountCents !== now.discountCents ||
    was.taxRateBasisPoints !== now.taxRateBasisPoints
  ) {
    const both = ({ discountCents, taxRateBasisPoints }: PricedFields) => ({
      discountCents,
      taxRateBasisPoints,
    });
    await write("discountTax", both(was), both(now));
  }
  if (linesText(was) !== linesText(now)) {
    // In an object: wentWith reads `after.with`, which every array has.
    await write(
      "lines",
      { lineItems: was.lineItems },
      { lineItems: now.lineItems },
    );
  }
}
