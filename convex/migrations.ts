import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  type MutationCtx,
} from "./_generated/server";
import { customerName, optionalText } from "./lib/customers";
import { nextNumber } from "./lib/documentNumbers";
import { defaultValidUntil } from "./lib/documentStatus";
import type { JobStatus } from "./lib/jobStatus";
import { insertJob, titleFromRequest } from "./lib/jobs";
import { upgradeCustomer } from "./lib/legacyCustomers";

/**
 * The one-off move to customers, jobs, quotes and invoices as separate records.
 * Deleted with the old fields once production has run it. How to run it:
 * docs/convex.md, "Moving to jobs and quotes".
 *
 * It is one transaction, so it all happens or none of it does. The dry run is
 * the real run, undone: it makes every change, writes down what it did, then
 * throws so Convex discards the lot. What it reports is what will happen.
 */

type Report = {
  counts: Record<string, number>;
  changes: string[];
  /** Left alone on purpose, for a person to look at. */
  look: string[];
};

class Log implements Report {
  counts: Record<string, number> = {};
  changes: string[] = [];
  look: string[] = [];
  see(what: string) {
    if (!this.look.includes(what)) this.look.push(what);
  }
  did(what: string, detail: string) {
    this.counts[what] = (this.counts[what] ?? 0) + 1;
    this.changes.push(`${what}: ${detail}`);
  }
  report(): Report {
    return { counts: this.counts, changes: this.changes, look: this.look };
  }
}

async function moveCustomers(ctx: MutationCtx, log: Log) {
  const seen = new Set<string>();
  for (const before of await ctx.db.query("customers").collect()) {
    const unsure = await upgradeCustomer(ctx, before);
    if (unsure) {
      const after = (await ctx.db.get(before._id)) as Doc<"customers">;
      const contact = after.primaryContactId
        ? await ctx.db.get(after.primaryContactId)
        : null;
      const old = [before.company, before.name, before.contact];
      log.did(
        "customer merged",
        `[${old.map((text) => text ?? "blank").join(" | ")}] is now ` +
          `${after.kind} "${after.name}", contact ${contact ? `"${contact.name}"${contact.title ? ` (${contact.title})` : ""}` : "none"}, ` +
          `${after.status}${after.notes === before.notes ? "" : `, notes "${after.notes}"`}`,
      );
    }
    for (const text of unsure ?? []) log.see(text);
    const name = customerName(await ctx.db.get(before._id)).toLowerCase();
    if (seen.has(name)) log.see(`Two customers are called "${name}"`);
    seen.add(name);
  }
  // Every company belonged to a customer. One that does not would be lost.
  const orphan = await ctx.db.query("businesses").first();
  if (orphan) throw new Error(`"${orphan.name}" has no customer to join`);
}

/** Website requests into their own table, keeping their files, job and
 * customer. Returns old id to new. */
async function moveRequests(ctx: MutationCtx, log: Log) {
  const moved = new Map<Id<"quotes">, Id<"quoteRequests">>();
  for (const { _id, _creationTime, ...request } of await ctx.db
    .query("quotes")
    .collect()) {
    const taken = await ctx.db
      .query("quoteRequests")
      .withIndex("by_requestId", (q) => q.eq("requestId", request.requestId))
      .first();
    if (taken) throw new Error(`${request.requestId} is in both tables`);
    moved.set(_id, await ctx.db.insert("quoteRequests", request));
    await ctx.db.delete(_id);
    log.did("website request moved", request.requestId);
  }
  return moved;
}

const REQUEST_NUMBER = /^Q-\d{4}-\d{3,4}$/;

/** What an old Job / PO box really said: nothing when it was blank or held a
 * website request's own number, which was never a customer's PO. */
function boxText(box: string | undefined): string | undefined {
  const text = optionalText(box);
  return text && !REQUEST_NUMBER.test(text) ? text : undefined;
}

/** The box took a job name or a PO. A customer's PO has a digit in it. */
const isPo = (text: string) => /\d/.test(text);

/** The PO from the old box, unless someone has since saved a different one. */
function keptPo(
  log: Log,
  number: string,
  saved: string | undefined,
  old: string,
): string {
  if (saved && saved !== old) {
    log.see(`${number} has PO "${saved}". Its old box said "${old}"`);
  }
  return saved ?? old;
}

async function moveJobs(ctx: MutationCtx, log: Log) {
  for (const job of await ctx.db
    .query("jobs")
    .withIndex("by_createdAt")
    .collect()) {
    if (job.seq !== undefined || !job.number.startsWith("TSWS-J-")) {
      const number = await nextNumber(ctx, "jobs", job.createdAt);
      await ctx.db.patch(job._id, { number, seq: undefined });
      log.did("job renumbered", `${job.number} is now ${number}`);
    }
    const po = optionalText(job.po);
    if (po) {
      const invoices = await ctx.db
        .query("invoices")
        .withIndex("by_job", (q) => q.eq("jobId", job._id))
        .collect();
      let carried = false;
      for (const invoice of invoices) {
        if (!boxText(invoice.jobPo) && !invoice.customerPo) {
          await ctx.db.patch(invoice._id, { customerPo: po });
          carried = true;
        }
      }
      // No invoice took it, so it is kept where someone will read it.
      if (!carried) {
        await ctx.db.patch(job._id, {
          scope: [job.scope, `Customer PO: ${po}`].filter(Boolean).join("\n"),
        });
      }
      log.did(
        "job PO moved",
        `${po} to ${carried ? "its invoices" : "the job's scope"}`,
      );
    }
    if (job.po !== undefined) await ctx.db.patch(job._id, { po: undefined });
  }
}

const JOB_STATUS_FOR: Record<Doc<"invoices">["status"], JobStatus> = {
  draft: "won",
  sent: "invoiced",
  paid: "closed",
  void: "lost",
};

type Requests = Map<Id<"quotes">, Id<"quoteRequests">>;

async function requestOf(
  ctx: MutationCtx,
  invoice: Doc<"invoices">,
  requests: Requests,
) {
  const id = invoice.quoteId && requests.get(invoice.quoteId);
  return id ? await ctx.db.get(id) : null;
}

/** A draft made from a website request was a quote wearing an invoice's
 * number. Shipped against or paid on, it is an invoice whatever its status
 * says, and anything already sent stays the invoice the customer has. */
async function isReallyAQuote(ctx: MutationCtx, invoice: Doc<"invoices">) {
  if (!invoice.quoteId || invoice.status !== "draft") return false;
  if (invoice.paymentsCents > 0) return false;
  const slips = await ctx.db.query("packingSlips").collect();
  return !slips.some((slip) => slip.invoiceId === invoice._id);
}

/** The one job an invoice and the website request it came from share: the
 * invoice's, else the request's, else a new one. The job is what ties the two
 * together from here on. */
async function jobFor(
  ctx: MutationCtx,
  log: Log,
  invoice: Doc<"invoices">,
  request: Doc<"quoteRequests"> | null,
  title: string,
): Promise<Id<"jobs">> {
  const requestJob = request?.jobId ? await ctx.db.get(request.jobId) : null;
  // A request matched to someone else must not put this invoice on their job.
  const sameCustomer = [request?.customerId, requestJob?.customerId].every(
    (id) => id === undefined || id === invoice.customerId,
  );
  let jobId =
    invoice.jobId ?? (sameCustomer ? requestJob?._id : undefined) ?? null;
  if (!jobId) {
    const customer = await ctx.db.get(invoice.customerId);
    jobId = await insertJob(ctx, {
      customerId: invoice.customerId,
      title,
      status: (await isReallyAQuote(ctx, invoice))
        ? "quoted"
        : JOB_STATUS_FOR[invoice.status],
      primaryContactId: customer?.primaryContactId,
      createdAt: invoice.issuedAt,
    });
    const job = await ctx.db.get(jobId);
    log.did(
      request ? "job made from a website request" : "job made from an invoice",
      `${invoice.number} (${invoice.status}) is on ${job?.number} "${title}", ${job?.status}`,
    );
  }
  if (request && sameCustomer && !requestJob) {
    await ctx.db.patch(request._id, { jobId, customerId: invoice.customerId });
  } else if (request && requestJob?._id !== jobId) {
    log.see(
      `${invoice.number} came from ${request.requestId}, which is on a different job or customer`,
    );
  }
  return jobId;
}

async function moveJobPo(
  ctx: MutationCtx,
  log: Log,
  invoice: Doc<"invoices">,
  requests: Requests,
) {
  if (invoice.jobPo === undefined) return;
  const text = boxText(invoice.jobPo);
  const patch: Partial<Doc<"invoices">> = { jobPo: undefined };
  if (!text) {
    log.did(
      "blank or request number dropped",
      `${invoice.number} "${invoice.jobPo.trim()}"`,
    );
  } else if (isPo(text)) {
    patch.customerPo = keptPo(log, invoice.number, invoice.customerPo, text);
    log.did("invoice PO kept", `${invoice.number} PO ${patch.customerPo}`);
  } else if (invoice.jobId) {
    throw new Error(
      `${invoice.number} says "${text}" but is already on a job. Sort it by hand first.`,
    );
  } else {
    const request = await requestOf(ctx, invoice, requests);
    patch.jobId = await jobFor(ctx, log, invoice, request, text);
    const job = await ctx.db.get(patch.jobId);
    if (job && job.title !== text) {
      await ctx.db.patch(job._id, {
        scope: [job.scope, text].filter(Boolean).join("\n"),
      });
      log.did(
        "job name kept in the scope",
        `${invoice.number} "${text}" on ${job.number} "${job.title}"`,
      );
    }
    if (invoice.status === "draft" && !request) {
      log.see(`${invoice.number} "${text}" is a draft. Is it a quote?`);
    }
  }
  await ctx.db.patch(invoice._id, patch);
}

async function moveInvoiceFromRequest(
  ctx: MutationCtx,
  log: Log,
  id: Id<"invoices">,
  requests: Requests,
) {
  const invoice = (await ctx.db.get(id)) as Doc<"invoices">;
  if (!invoice.quoteId) return;
  const request = await requestOf(ctx, invoice, requests);
  const title = request ? titleFromRequest(request) : invoice.number;
  const jobId = await jobFor(ctx, log, invoice, request, title);
  if (!(await isReallyAQuote(ctx, invoice))) {
    await ctx.db.patch(id, { quoteId: undefined, jobId });
    log.did(
      "invoice kept, tied to its request by a job",
      `${invoice.number} from ${request?.requestId ?? "a deleted request"} on ${(await ctx.db.get(jobId))?.number}`,
    );
    return;
  }
  const number = await nextNumber(ctx, "shopQuotes", invoice.issuedAt);
  await ctx.db.insert("shopQuotes", {
    number,
    status: "draft",
    customerId: invoice.customerId,
    jobId,
    requestId: request?._id,
    customerPo: invoice.customerPo,
    issuedAt: invoice.issuedAt,
    validUntil: defaultValidUntil(invoice.issuedAt),
    lineItems: invoice.lineItems,
    discountCents: invoice.discountCents,
    taxRateBasisPoints: invoice.taxRateBasisPoints,
    notes: invoice.notes,
    createdAt: invoice.createdAt,
    updatedAt: Date.now(),
  });
  if (invoice.pdfStorageId) await ctx.storage.delete(invoice.pdfStorageId);
  await ctx.db.delete(id);
  log.did("draft invoice is now a quote", `${invoice.number} is now ${number}`);
}

/** The slip's old PO box, by the invoice box's rules, and its invoice's job. */
async function moveSlips(ctx: MutationCtx, log: Log) {
  for (const slip of await ctx.db.query("packingSlips").collect()) {
    const patch: Partial<Doc<"packingSlips">> = {};
    const invoice = slip.invoiceId ? await ctx.db.get(slip.invoiceId) : null;
    if (
      !slip.jobId &&
      invoice?.jobId &&
      invoice.customerId === slip.customerId
    ) {
      patch.jobId = invoice.jobId;
      log.did(
        "packing slip put on its invoice's job",
        `${slip.number} with ${invoice.number}`,
      );
    }
    if (slip.poNumber !== undefined) {
      patch.poNumber = undefined;
      const text = boxText(slip.poNumber);
      if (!text) {
        log.did(
          "blank or request number dropped",
          `${slip.number} "${slip.poNumber.trim()}"`,
        );
      } else if (isPo(text)) {
        patch.customerPo = keptPo(log, slip.number, slip.customerPo, text);
        log.did(
          "packing slip PO kept",
          `${slip.number} PO ${patch.customerPo}`,
        );
      } else {
        const label = optionalText(slip.jobProject);
        patch.jobProject = label && label !== text ? `${label}, ${text}` : text;
        log.did(
          "packing slip job name kept",
          `${slip.number} "${patch.jobProject}"`,
        );
      }
    }
    if (Object.keys(patch).length > 0) await ctx.db.patch(slip._id, patch);
  }
}

export const move = internalMutation({
  args: { dryRun: v.boolean() },
  handler: async (ctx, { dryRun }): Promise<Report> => {
    const log = new Log();
    await moveCustomers(ctx, log);
    const requests = await moveRequests(ctx, log);
    await moveJobs(ctx, log);
    for (const invoice of await ctx.db
      .query("invoices")
      .withIndex("by_createdAt")
      .collect()) {
      await moveJobPo(ctx, log, invoice, requests);
      await moveInvoiceFromRequest(ctx, log, invoice._id, requests);
    }
    await moveSlips(ctx, log);
    // Throwing is what undoes a dry run, so the report travels on the error.
    if (dryRun) throw new ConvexError({ dryRun: log.report() });
    return log.report();
  },
});

/** `convex run migrations:run '{"dryRun":true}'`, then with false. */
export const run = internalAction({
  args: { dryRun: v.boolean() },
  handler: async (ctx, { dryRun }): Promise<Report> => {
    try {
      return await ctx.runMutation(internal.migrations.move, { dryRun });
    } catch (error) {
      const report =
        dryRun && error instanceof ConvexError ? error.data?.dryRun : null;
      if (report) return report;
      throw error;
    }
  },
});
