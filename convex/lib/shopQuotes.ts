import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { nextNumber } from "./documentNumbers";
import { defaultValidUntil } from "./documentStatus";
import { advanceJob } from "./jobs";
import { assertPricing, DEFAULT_TAX_BASIS_POINTS } from "./lineItems";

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
