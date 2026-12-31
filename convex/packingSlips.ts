import { ConvexError, v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { requireAccess } from "./lib/access";
import {
  assertActiveCustomer,
  assertNotArchived,
  assertNotVoid,
  isArchived,
  isLive,
  seesArchived,
} from "./lib/archive";
import { assertSeen, keysOf } from "./lib/boxes";
import { addressee, customerName, jobOf, loadCustomer } from "./lib/customers";
import { requireDate, sameDay } from "./lib/dates";
import { nextNumber } from "./lib/documentNumbers";
import { loadVisibleJob } from "./lib/jobs";
import { type LineItem, slipLineValidator } from "./lib/lineItems";
import { linesToStore } from "./lib/mergeLines";
import { putAway } from "./lib/putAway";
import { assertCanCopy, assertQuantity } from "./lib/quantity";
import {
  internalMutation,
  type MutationCtx,
  mutation,
  query,
} from "./lib/server";
import { assertNoteFits, PACKING_SLIP_NOTES } from "./noteLines";

/** Writing slips takes seeing them all, as reading one does. */
async function requireSlipWrite(ctx: MutationCtx, token: string) {
  await requireAccess(ctx, token, "jobs.write");
  await requireAccess(ctx, token, "jobs.read.all");
}

async function insertSlip(
  ctx: MutationCtx,
  customer: Doc<"customers">,
  extra: Partial<Doc<"packingSlips">> = {},
) {
  const now = Date.now();
  return await ctx.db.insert("packingSlips", {
    number: await nextNumber(ctx, "packingSlips", now),
    customerId: customer._id,
    shipToName: customerName(customer),
    shipToAddress: customer.address,
    shippedAt: now,
    lineItems: [],
    ...extra,
    createdAt: now,
    updatedAt: now,
  });
}

/** Start a slip for a customer, or on a job, which already says who the
 * customer is and where the work goes. */
export const create = mutation({
  args: {
    token: v.string(),
    for: v.union(
      v.object({ customerId: v.id("customers") }),
      v.object({ jobId: v.id("jobs") }),
    ),
  },
  returns: v.id("packingSlips"),
  handler: async (ctx, { token, for: target }) => {
    await requireSlipWrite(ctx, token);
    if ("customerId" in target) {
      const customer = await loadCustomer(ctx, target.customerId);
      assertActiveCustomer(customer);
      return await insertSlip(ctx, customer);
    }
    const job = await loadVisibleJob(ctx, token, target.jobId);
    return await insertSlip(ctx, await loadCustomer(ctx, job.customerId), {
      jobId: job._id,
      jobProject: job.title,
      ...(job.siteAddress ? { shipToAddress: job.siteAddress } : {}),
    });
  },
});

/** Hourly lines are labour, not something in the box. */
const isGoods = (line: LineItem) => line.unit !== "hr";

/** Copies the customer, PO and goods from an invoice. */
export const createFromInvoice = mutation({
  args: { token: v.string(), invoiceId: v.id("invoices") },
  handler: async (ctx, args) => {
    await requireSlipWrite(ctx, args.token);
    // The slip copies the invoice's lines, so the caller must be able to read it.
    await requireAccess(ctx, args.token, "financials.read");
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) throw new Error("That invoice no longer exists");
    assertNotArchived(invoice, "invoice");
    assertNotVoid(invoice);
    if (invoice.milestone) {
      throw new ConvexError(
        "This invoice bills a proposal milestone, not goods. Start the packing slip from the job.",
      );
    }
    const customer = await loadCustomer(ctx, invoice.customerId);
    const job = await jobOf(ctx, invoice);
    if (job) assertNotArchived(job, "job");
    assertCanCopy(invoice.lineItems, {
      making: "Packing slip",
      from: "invoice",
      copied: isGoods,
    });
    const slipId = await insertSlip(ctx, customer, {
      invoiceId: invoice._id,
      jobId: job?._id,
      jobProject: job?.title,
      // The goods go to the work, which may not be where the bill goes.
      ...(job?.siteAddress ? { shipToAddress: job.siteAddress } : {}),
      customerPo: invoice.customerPo,
      lineItems: invoice.lineItems.filter(isGoods).map((line) => ({
        partNumber: "",
        description: line.description,
        qty: line.qty,
        unit: line.unit,
      })),
    });
    // The invoice now bills this slip's goods.
    await ctx.db.patch(invoice._id, {
      packingSlipIds: [...(invoice.packingSlipIds ?? []), slipId],
    });
    return slipId;
  },
});

const boxes = {
  shipToName: v.optional(v.string()),
  shipToAddress: v.optional(v.string()),
  shippedAt: v.optional(v.number()),
  customerPo: v.optional(v.string()),
  jobProject: v.optional(v.string()),
  shippedVia: v.optional(v.string()),
  tracking: v.optional(v.string()),
  packages: v.optional(v.string()),
  notes: v.optional(v.string()),
};

export const update = mutation({
  args: {
    token: v.string(),
    id: v.id("packingSlips"),
    ...boxes,
    /** What the boxes sent said before they were changed. */
    were: v.optional(v.object(boxes)),
    lineItems: v.optional(v.array(slipLineValidator)),
    /** The lines as they were before they were changed. */
    linesWere: v.optional(v.array(slipLineValidator)),
  },
  handler: async (ctx, { token, id, were, linesWere, ...fields }) => {
    await requireSlipWrite(ctx, token);
    const slip = await ctx.db.get(id);
    if (!slip) throw new Error("That packing slip no longer exists");
    assertNotArchived(slip, "packing slip");
    assertNoteFits(fields.notes, PACKING_SLIP_NOTES, "packing slip");
    assertSeen(keysOf(boxes), slip, fields, were);
    // Checked when it changes, so a slip saved before the rule still saves.
    if (
      fields.shippedAt !== undefined &&
      !sameDay(fields.shippedAt, slip.shippedAt)
    ) {
      requireDate(fields.shippedAt, "Ship date");
    }
    for (const line of fields.lineItems ?? []) assertQuantity(line.qty);
    await ctx.db.patch(id, {
      ...fields,
      ...(fields.lineItems
        ? {
            lineItems: linesToStore(
              slip.lineItems,
              fields.lineItems,
              linesWere,
            ),
          }
        : {}),
      updatedAt: Date.now(),
    });
  },
});

export const get = query({
  args: { token: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    await requireAccess(ctx, args.token, "jobs.read.all");
    const id = ctx.db.normalizeId("packingSlips", args.id);
    const slip = id && (await ctx.db.get(id));
    if (!slip) return null;
    const customer = await ctx.db.get(slip.customerId);
    const invoice = slip.invoiceId ? await ctx.db.get(slip.invoiceId) : null;
    return {
      ...slip,
      customerName: customerName(customer),
      // A void or archived invoice no longer bills it, so another may.
      invoice:
        invoice && isLive(invoice)
          ? { _id: invoice._id, number: invoice.number }
          : null,
    };
  },
});

export const list = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const access = await requireAccess(ctx, args.token, "jobs.read.all");
    const withArchived = seesArchived(access, "slip");
    const slips = await ctx.db
      .query("packingSlips")
      .withIndex("by_createdAt")
      .order("desc")
      .collect();
    const rows = [];
    for (const slip of slips) {
      if (isArchived(slip) && !withArchived) continue;
      const customer = await ctx.db.get(slip.customerId);
      rows.push({
        ...slip,
        customerName: customerName(customer),
        archived: isArchived(slip),
        putAway: await putAway(ctx, access, "slip", slip),
      });
    }
    return rows;
  },
});

/** Everything the renderer needs, gathered under the caller's session. It
 * has to stay a mutation, as in invoicePdfData.ts. */
export const loadForPdf = internalMutation({
  args: { token: v.string(), id: v.id("packingSlips") },
  handler: async (ctx, { token, id }) => {
    await requireAccess(ctx, token, "jobs.read.all");
    const slip = await ctx.db.get(id);
    if (!slip) throw new Error("That packing slip no longer exists");
    assertNotArchived(slip, "packing slip");
    const customer = await ctx.db.get(slip.customerId);
    const job = await jobOf(ctx, slip);
    const to = customer ? await addressee(ctx, customer, job, "job") : null;
    return {
      input: {
        number: slip.number,
        shippedAt: slip.shippedAt,
        customer: {
          name: to?.name ?? "",
          individual: to?.individual,
          contact: to?.contact,
          phone: to?.phone,
        },
        shipToName: slip.shipToName,
        shipToAddress: slip.shipToAddress,
        customerPo: slip.customerPo,
        jobProject: slip.jobProject,
        shippedVia: slip.shippedVia,
        tracking: slip.tracking,
        packages: slip.packages,
        lineItems: slip.lineItems,
        notes: slip.notes,
      },
    };
  },
});
