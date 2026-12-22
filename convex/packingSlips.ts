import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  mutation,
  query,
} from "./_generated/server";
import { requireAccess, requireWidest } from "./lib/access";
import { addressee, customerName, loadCustomer } from "./lib/customers";
import { requireDate, sameDay } from "./lib/dates";
import { nextNumber } from "./lib/documentNumbers";
import { loadVisibleJob } from "./lib/jobs";
import { JOB_READ } from "./lib/permissions";
import { assertNoteFits, PACKING_SLIP_NOTES } from "./noteLines";

const lineItemValidator = v.object({
  partNumber: v.string(),
  description: v.string(),
  qty: v.number(),
  unit: v.string(),
});

/** A slip on a job is that job's paperwork: writing it needs the job in the
 * caller's scope, the same as editing the job. A slip on no job needs only
 * `jobs.write`, as creating one does. */
async function requireJobInScope(
  ctx: MutationCtx,
  token: string,
  jobId: Id<"jobs"> | undefined,
) {
  if (jobId)
    await requireWidest(ctx, token, JOB_READ, { kind: "job", id: jobId });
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
    await requireAccess(ctx, token, "jobs.write");
    if ("customerId" in target) {
      return await insertSlip(ctx, await loadCustomer(ctx, target.customerId));
    }
    const job = await loadVisibleJob(ctx, token, target.jobId);
    return await insertSlip(ctx, await loadCustomer(ctx, job.customerId), {
      jobId: job._id,
      jobProject: job.title,
      ...(job.siteAddress ? { shipToAddress: job.siteAddress } : {}),
    });
  },
});

/** Copies the customer, PO and lines from an invoice. Hourly lines are labour,
 * not something in the box, so they stay behind. */
export const createFromInvoice = mutation({
  args: { token: v.string(), invoiceId: v.id("invoices") },
  handler: async (ctx, args) => {
    await requireAccess(ctx, args.token, "jobs.write");
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) throw new Error("That invoice no longer exists");
    await requireJobInScope(ctx, args.token, invoice.jobId);
    const customer = await loadCustomer(ctx, invoice.customerId);
    const linked = invoice.jobId ? await ctx.db.get(invoice.jobId) : null;
    // Another customer's job must never put its site on this customer's slip.
    const job = linked?.customerId === customer._id ? linked : null;
    return await insertSlip(ctx, customer, {
      invoiceId: invoice._id,
      jobId: job?._id,
      jobProject: job?.title,
      // The goods go to the work, which may not be where the bill goes.
      ...(job?.siteAddress ? { shipToAddress: job.siteAddress } : {}),
      customerPo: invoice.customerPo,
      lineItems: invoice.lineItems
        .filter((line) => line.unit !== "hr")
        .map((line) => ({
          partNumber: "",
          description: line.description,
          qty: line.qty,
          unit: line.unit,
        })),
    });
  },
});

export const update = mutation({
  args: {
    token: v.string(),
    id: v.id("packingSlips"),
    shipToName: v.optional(v.string()),
    shipToAddress: v.optional(v.string()),
    shippedAt: v.optional(v.number()),
    customerPo: v.optional(v.string()),
    jobProject: v.optional(v.string()),
    shippedVia: v.optional(v.string()),
    tracking: v.optional(v.string()),
    packages: v.optional(v.string()),
    lineItems: v.optional(v.array(lineItemValidator)),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, { token, id, ...fields }) => {
    await requireAccess(ctx, token, "jobs.write");
    const slip = await ctx.db.get(id);
    if (!slip) throw new Error("That packing slip no longer exists");
    await requireJobInScope(ctx, token, slip.jobId);
    assertNoteFits(fields.notes, PACKING_SLIP_NOTES, "packing slip");
    // Checked when it changes, so a slip saved before the rule still saves.
    if (
      fields.shippedAt !== undefined &&
      !sameDay(fields.shippedAt, slip.shippedAt)
    ) {
      requireDate(fields.shippedAt, "Ship date");
    }
    for (const line of fields.lineItems ?? []) {
      if (!Number.isFinite(line.qty) || line.qty < 0) {
        throw new Error(`Line quantity must be zero or more, got ${line.qty}`);
      }
    }
    await ctx.db.patch(id, { ...fields, updatedAt: Date.now() });
  },
});

export const get = query({
  args: { token: v.string(), id: v.id("packingSlips") },
  handler: async (ctx, args) => {
    await requireAccess(ctx, args.token, "jobs.read.all");
    const slip = await ctx.db.get(args.id);
    if (!slip) return null;
    const customer = await ctx.db.get(slip.customerId);
    const invoice = slip.invoiceId ? await ctx.db.get(slip.invoiceId) : null;
    return {
      ...slip,
      customerName: customerName(customer),
      invoice: invoice ? { _id: invoice._id, number: invoice.number } : null,
    };
  },
});

export const list = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    await requireAccess(ctx, args.token, "jobs.read.all");
    const slips = await ctx.db
      .query("packingSlips")
      .withIndex("by_createdAt")
      .order("desc")
      .collect();
    const rows = [];
    for (const slip of slips) {
      const customer = await ctx.db.get(slip.customerId);
      rows.push({
        ...slip,
        customerName: customerName(customer),
      });
    }
    return rows;
  },
});

export const remove = mutation({
  args: { token: v.string(), id: v.id("packingSlips") },
  handler: async (ctx, args) => {
    await requireAccess(ctx, args.token, "jobs.write");
    const slip = await ctx.db.get(args.id);
    if (!slip) throw new Error("That packing slip no longer exists");
    await requireJobInScope(ctx, args.token, slip.jobId);
    await ctx.db.delete(args.id);
  },
});

/** Everything the renderer needs, gathered under the caller's session. */
export const loadForPdf = internalQuery({
  args: { token: v.string(), id: v.id("packingSlips") },
  handler: async (ctx, { token, id }) => {
    await requireAccess(ctx, token, "jobs.read.all");
    const slip = await ctx.db.get(id);
    if (!slip) throw new Error("That packing slip no longer exists");
    const customer = await ctx.db.get(slip.customerId);
    const job = slip.jobId ? await ctx.db.get(slip.jobId) : null;
    const to = customer ? await addressee(ctx, customer, job, "job") : null;
    return {
      previousStorageId: slip.pdfStorageId,
      input: {
        number: slip.number,
        shippedAt: slip.shippedAt,
        customer: {
          name: to?.name ?? "",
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

/** Point the slip at the new file and delete the one it replaces. */
export const attachPdf = internalMutation({
  args: {
    id: v.id("packingSlips"),
    storageId: v.id("_storage"),
    previousStorageId: v.optional(v.id("_storage")),
  },
  returns: v.null(),
  handler: async (ctx, { id, storageId, previousStorageId }) => {
    await ctx.db.patch(id, { pdfStorageId: storageId, updatedAt: Date.now() });
    if (previousStorageId && previousStorageId !== storageId) {
      await ctx.storage.delete(previousStorageId);
    }
    return null;
  },
});
