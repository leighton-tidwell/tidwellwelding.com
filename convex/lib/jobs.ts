import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { requireWidest } from "./access";
import { ensureBusinessForCustomer, optionalText } from "./businesses";
import { type JobStatus, jobNumber } from "./jobStatus";
import { JOB_READ } from "./permissions";

/**
 * Writing jobs from the places that start one: the jobs screen, the quote
 * inbox and the backfill. Reads and access live in convex/jobs.ts and
 * convex/lib/access.ts.
 */

type NewJob = {
  businessId: Id<"businesses">;
  title: string;
  scope?: string;
  status: JobStatus;
  managerId?: Id<"adminUsers">;
  primaryContactId?: Id<"contacts">;
  siteAddress?: string;
  po?: string;
  startsAt?: number;
  dueAt?: number;
  createdBy?: Id<"adminUsers">;
  createdAt?: number;
};

/** Insert a job under the next number. Mutations are serialized, so reading
 * the highest seq and writing the next one cannot hand out a number twice. */
export async function insertJob(ctx: MutationCtx, fields: NewJob) {
  const last = await ctx.db
    .query("jobs")
    .withIndex("by_seq")
    .order("desc")
    .first();
  const seq = (last?.seq ?? 0) + 1;
  const now = Date.now();
  return await ctx.db.insert("jobs", {
    ...fields,
    seq,
    number: jobNumber(seq),
    createdAt: fields.createdAt ?? now,
    updatedAt: now,
  });
}

/** A record started on a job: the job must be one the caller can see, and
 * it must belong to the business the record bills. */
export async function assertJobForCustomer(
  ctx: MutationCtx,
  token: string,
  jobId: Id<"jobs">,
  customerId: Id<"customers">,
): Promise<Doc<"jobs">> {
  await requireWidest(ctx, token, JOB_READ, { kind: "job", id: jobId });
  const job = await ctx.db.get(jobId);
  if (!job) throw new Error("That job no longer exists");
  const business = await ctx.db.get(job.businessId);
  if (business?.customerId !== customerId) {
    throw new Error("That job is for another business");
  }
  return job;
}

/** Move a job forward only from the statuses listed, so a later stage set by
 * hand is never pulled back by an automatic step. */
export async function advanceJob(
  ctx: MutationCtx,
  jobId: Id<"jobs"> | undefined,
  from: readonly JobStatus[],
  to: JobStatus,
) {
  if (!jobId) return;
  const job = await ctx.db.get(jobId);
  if (job && from.includes(job.status)) {
    await ctx.db.patch(jobId, { status: to, updatedAt: Date.now() });
  }
}

/** The lead job a quote request opens once it is saved to a business. A quote
 * that already has one keeps it. */
export async function openLeadJob(
  ctx: MutationCtx,
  quote: Doc<"quotes">,
  customer: Doc<"customers">,
  createdBy: Id<"adminUsers">,
): Promise<Id<"jobs">> {
  if (quote.jobId && (await ctx.db.get(quote.jobId))) return quote.jobId;
  const { id: businessId } = await ensureBusinessForCustomer(
    ctx,
    customer,
    createdBy,
  );
  const business = await ctx.db.get(businessId);
  const jobId = await insertJob(ctx, {
    businessId,
    title: titleFromQuote(quote),
    status: "lead",
    primaryContactId: business?.primaryContactId,
    siteAddress: optionalText(quote.job.location),
    createdBy,
  });
  await ctx.db.patch(quote._id, { jobId });
  return jobId;
}

const TITLE_MAX = 80;

/** A job title from the customer's own words: the first line of the request,
 * cut at a word near 80 characters. */
export function titleFromQuote(quote: Doc<"quotes">): string {
  const line = quote.job.desc.trim().split("\n")[0]?.trim() ?? "";
  const base = line || quote.job.type;
  if (base.length <= TITLE_MAX) return base;
  const cut = base.slice(0, TITLE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/* ------------------------------------------------------------ backfill --- */

export type Chain = {
  quotes: Doc<"quotes">[];
  invoices: Doc<"invoices">[];
  slips: Doc<"packingSlips">[];
};

export type ChainStart =
  | { kind: "quote"; doc: Doc<"quotes"> }
  | { kind: "invoice"; doc: Doc<"invoices"> }
  | { kind: "slip"; doc: Doc<"packingSlips"> };

/** Every record joined to `start` through quoteId and invoiceId, in both
 * directions: a quote's invoices, their slips, and a slip's invoice's quote. */
export async function collectChain(
  ctx: MutationCtx,
  start: ChainStart,
): Promise<Chain> {
  const quotes = new Map<string, Doc<"quotes">>();
  const invoices = new Map<string, Doc<"invoices">>();
  const slips = new Map<string, Doc<"packingSlips">>();
  const queue: ChainStart[] = [start];
  for (let next = queue.pop(); next; next = queue.pop()) {
    if (next.kind === "quote") {
      if (quotes.has(next.doc._id)) continue;
      quotes.set(next.doc._id, next.doc);
      const quoteId = next.doc._id;
      for (const doc of await ctx.db
        .query("invoices")
        .withIndex("by_quote", (q) => q.eq("quoteId", quoteId))
        .collect()) {
        queue.push({ kind: "invoice", doc });
      }
    } else if (next.kind === "invoice") {
      if (invoices.has(next.doc._id)) continue;
      invoices.set(next.doc._id, next.doc);
      const invoiceId = next.doc._id;
      if (next.doc.quoteId) {
        const doc = await ctx.db.get(next.doc.quoteId);
        if (doc) queue.push({ kind: "quote", doc });
      }
      for (const doc of await ctx.db
        .query("packingSlips")
        .withIndex("by_invoice", (q) => q.eq("invoiceId", invoiceId))
        .collect()) {
        queue.push({ kind: "slip", doc });
      }
    } else {
      if (slips.has(next.doc._id)) continue;
      slips.set(next.doc._id, next.doc);
      if (next.doc.invoiceId) {
        const doc = await ctx.db.get(next.doc.invoiceId);
        if (doc) queue.push({ kind: "invoice", doc });
      }
    }
  }
  return {
    quotes: [...quotes.values()],
    invoices: [...invoices.values()],
    slips: [...slips.values()],
  };
}

/** Where an older chain stands, read off its records. */
export function statusFromChain(chain: Chain): JobStatus {
  const live = chain.invoices.filter((i) => i.status !== "void");
  if (chain.invoices.length > 0 && live.length === 0) return "lost";
  if (live.length > 0) {
    if (live.every((i) => i.status === "paid")) return "closed";
    if (live.some((i) => i.status !== "draft")) return "invoiced";
    // A draft raised from a quote is how the shop prices a quote.
    return chain.quotes.length > 0 ? "quoted" : "won";
  }
  if (chain.slips.length > 0) return "complete";
  return chain.quotes.some((q) => q.status === "quoted") ? "quoted" : "lead";
}

export function titleFromChain(chain: Chain): string {
  const quote = chain.quotes[0];
  if (quote) return titleFromQuote(quote);
  const project = chain.slips
    .map((s) => optionalText(s.jobProject))
    .find(Boolean);
  if (project) return project;
  const po = chain.invoices.map((i) => optionalText(i.jobPo)).find(Boolean);
  if (po) return po;
  const invoice = chain.invoices[0];
  if (invoice) return `Invoice ${invoice.number}`;
  return `Packing slip ${chain.slips[0]?.number ?? ""}`.trim();
}

/** The customer a chain bills, which decides its business. */
export function customerOfChain(chain: Chain): Id<"customers"> | undefined {
  return (
    chain.invoices[0]?.customerId ??
    chain.slips[0]?.customerId ??
    chain.quotes.find((q) => q.customerId)?.customerId
  );
}
