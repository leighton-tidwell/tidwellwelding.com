import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { type MutationCtx, mutation, query } from "./_generated/server";
import { phoneLine } from "./emailTemplates";
import { requireAccess } from "./lib/access";
import {
  assertActiveCustomer,
  assertNotArchived,
  isArchived,
  isLive,
  liveQuoteFor,
  requestStanding,
} from "./lib/archive";
import {
  customerName,
  insertContact,
  insertCustomer,
  loadCustomer,
  optionalText,
  setPrimaryContact,
} from "./lib/customers";
import { insertJob, requireJobScope, titleFromRequest } from "./lib/jobs";
import { putAway, putAwayValidator } from "./lib/putAway";
import { usableQuantity } from "./lib/quantity";
import { estimateValidator, readEstimate } from "./lib/requestEstimate";
import { insertShopQuote } from "./lib/shopQuotes";
import { readLaborRate } from "./settings";

/**
 * The website quote requests, as the operator works through them.
 *
 * Deliberately a separate module from quotes.ts: that file is the public
 * submit path, and keeping the operator's read queries out of it means a
 * change here can never widen what an anonymous caller can reach. Every
 * function goes through requireAccess, the same gate the invoice and customer
 * functions use.
 *
 * The two mutations at the bottom are the only writes here, and they exist so
 * the inbox is not a dead end: an operator can turn a request into a customer
 * with a job, and into a draft quote, without retyping the contact details or
 * the AI's hours.
 */

const summaryValidator = v.object({
  _id: v.id("quoteRequests"),
  requestId: v.string(),
  name: v.string(),
  company: v.optional(v.string()),
  phone: v.string(),
  email: v.optional(v.string()),
  jobType: v.string(),
  jobDesc: v.string(),
  slot: v.string(),
  status: v.string(),
  createdAt: v.number(),
  /** Attachment count, so the list can show a paperclip without loading blobs. */
  fileCount: v.number(),
  /** Absent when the row carries no usable draft. */
  dollarsLow: v.optional(v.number()),
  dollarsHigh: v.optional(v.number()),
  /** The shop's quote for this request, so the list can show at a glance
   * which ones have been answered. */
  quoteNumber: v.optional(v.string()),
  archived: v.boolean(),
  putAway: v.optional(putAwayValidator),
});

/**
 * Newest first — an inbox is read from the top. Unfiltered on purpose: the
 * console searches, filters and counts what it holds. Whoever may read these
 * may also archive them, so the archived ones are in it for everyone.
 */
export const list = query({
  args: { token: v.string() },
  returns: v.array(summaryValidator),
  handler: async (ctx, { token }) => {
    const access = await requireAccess(ctx, token, "quotes.inbox");
    const rows = await ctx.db
      .query("quoteRequests")
      .withIndex("by_createdAt")
      .order("desc")
      .collect();

    // One pass over the quotes that answer a request, rather than a lookup
    // per row: the inbox renders every request, and a per-row query would be a
    // read per request on every page load.
    const numberByRequest = new Map<string, string>();
    for (const quote of await ctx.db.query("shopQuotes").collect()) {
      if (quote.requestId && isLive(quote))
        numberByRequest.set(quote.requestId, quote.number);
    }

    const away = new Map(
      await Promise.all(
        rows.map(
          async (row) =>
            [row._id, await putAway(ctx, access, "request", row)] as const,
        ),
      ),
    );

    return rows.map((row) => {
      const estimate = readEstimate(row.estimate);
      const quoteNumber = numberByRequest.get(row._id);
      return {
        _id: row._id,
        requestId: row.requestId,
        name: row.name,
        company: row.company,
        phone: row.phone,
        email: row.email,
        jobType: row.job.type,
        jobDesc: row.job.desc,
        slot: row.slot,
        status: requestStanding(row, quoteNumber !== undefined),
        createdAt: row.createdAt,
        fileCount: row.files?.length ?? 0,
        archived: isArchived(row),
        putAway: away.get(row._id),
        ...(estimate
          ? {
              dollarsLow: estimate.dollarsLow,
              dollarsHigh: estimate.dollarsHigh,
            }
          : {}),
        ...(quoteNumber === undefined ? {} : { quoteNumber }),
      };
    });
  },
});

const detailValidator = v.object({
  _id: v.id("quoteRequests"),
  requestId: v.string(),
  name: v.string(),
  company: v.optional(v.string()),
  phone: v.string(),
  email: v.optional(v.string()),
  job: v.object({
    type: v.string(),
    material: v.optional(v.string()),
    desc: v.string(),
    dims: v.optional(v.string()),
    thickness: v.optional(v.string()),
    quantity: v.optional(v.string()),
    timeline: v.optional(v.string()),
    location: v.optional(v.string()),
    compQuote: v.optional(v.string()),
    /** Names the customer's browser listed. Rows from before #17 have only
     * these — no stored blob to download. */
    photoNames: v.optional(v.array(v.string())),
  }),
  files: v.array(
    v.object({
      name: v.string(),
      contentType: v.string(),
      size: v.number(),
      competitor: v.boolean(),
      /** null when the blob is gone from storage; the row still lists it. */
      url: v.union(v.string(), v.null()),
    }),
  ),
  estimate: v.union(estimateValidator, v.null()),
  slot: v.string(),
  status: v.string(),
  createdAt: v.number(),
  archived: v.boolean(),
  /** The saved customer this request was turned into, if it has been. Null
   * when it has not — or when the linked customer has since been deleted,
   * which reads the same way to the operator: there is nobody to open. */
  customer: v.union(
    v.object({ _id: v.id("customers"), name: v.string() }),
    v.null(),
  ),
  /** The shop's quote for this request, if one has been made. */
  quote: v.union(
    v.object({
      _id: v.id("shopQuotes"),
      number: v.string(),
      status: v.string(),
    }),
    v.null(),
  ),
});

/**
 * One request with download links for its uploads. requireAccess guards who is
 * given a link. The link itself is a long random address that opens without a
 * sign-in for as long as the file exists, as it must in the shop's email.
 *
 * `files` is always an array. A request submitted before #17 simply has none,
 * which is an ordinary empty inbox item, not an error.
 */
export const get = query({
  args: { token: v.string(), id: v.string() },
  returns: v.union(detailValidator, v.null()),
  handler: async (ctx, args) => {
    await requireAccess(ctx, args.token, "quotes.inbox");
    const id = ctx.db.normalizeId("quoteRequests", args.id);
    const row = id && (await ctx.db.get(id));
    if (!row) return null;

    const files = [];
    for (const file of row.files ?? []) {
      files.push({
        name: file.name,
        contentType: file.contentType,
        size: file.size,
        competitor: file.kind === "competitor",
        url: await ctx.storage.getUrl(file.storageId),
      });
    }

    const customer = row.customerId ? await ctx.db.get(row.customerId) : null;
    const quote = await liveQuoteFor(ctx, row._id);

    return {
      _id: row._id,
      requestId: row.requestId,
      name: row.name,
      company: row.company,
      phone: row.phone,
      email: row.email,
      job: row.job,
      files,
      estimate: readEstimate(row.estimate),
      slot: row.slot,
      status: requestStanding(row, quote !== null),
      createdAt: row.createdAt,
      archived: isArchived(row),
      customer: customer
        ? { _id: customer._id, name: customerName(customer) }
        : null,
      quote: quote
        ? { _id: quote._id, number: quote.number, status: quote.status }
        : null,
    };
  },
});

/* ------------------------------------------------------- request → work --- */

/** The one person whose phone is the one given. The same extension is surest; a
 * number with no extension also matches one that has it. Coworkers can share a
 * line, so when several people fit, none of them is picked. */
function personByPhone(
  people: Doc<"contacts">[],
  phone: string,
): Doc<"contacts"> | undefined {
  const line = phoneLine(phone);
  if (!line) return undefined;
  const onNumber = people.flatMap((person) => {
    const theirs = phoneLine(person.phone ?? "");
    return theirs?.number === line.number
      ? [{ person, extension: theirs.extension }]
      : [];
  });
  const same = onNumber.filter((p) => p.extension === line.extension);
  if (same.length) return same.length === 1 ? same[0]?.person : undefined;
  // "x12 after 5" may be extension 12, so it is neither that nor the front desk.
  const unclear = onNumber.some(
    (p) =>
      p.extension && line.extension && /\s/.test(p.extension + line.extension),
  );
  const open = onNumber.filter((p) => !p.extension || !line.extension);
  return open.length === 1 && !unclear ? open[0]?.person : undefined;
}

/** The person who sent a request, at the company it was linked to: the contact
 * already on file, matched by email, name or phone, or a new one. */
async function contactForRequest(
  ctx: MutationCtx,
  customer: Doc<"customers">,
  request: Doc<"quoteRequests">,
  createdBy: Id<"adminUsers">,
): Promise<Id<"contacts"> | undefined> {
  if (customer.kind === "individual") return undefined;
  const email = request.email?.trim().toLowerCase();
  const name = request.name.trim().toLowerCase();
  const people = (
    await ctx.db
      .query("contacts")
      .withIndex("by_customer", (q) => q.eq("customerId", customer._id))
      .collect()
  ).filter((contact) => contact.active);
  // Surest first: an office phone is often shared by several people.
  const known =
    people.find((c) => email && c.email?.toLowerCase() === email) ??
    people.find((c) => c.name.toLowerCase() === name) ??
    personByPhone(people, request.phone);
  if (known) return known._id;
  const contactId = await insertContact(ctx, customer._id, request);
  if (!customer.primaryContactId) {
    await setPrimaryContact(ctx, customer, contactId, createdBy);
  }
  return contactId;
}

/** Link a request to its customer and open the lead job for it. A request that
 * already has a job for this customer keeps it, unless that job is archived. */
async function openLeadJob(
  ctx: MutationCtx,
  request: Doc<"quoteRequests">,
  customer: Doc<"customers">,
  createdBy: Id<"adminUsers">,
) {
  const live = request.jobId ? await ctx.db.get(request.jobId) : null;
  const kept =
    live?.customerId === customer._id && isLive(live) ? live._id : undefined;
  if (!kept) assertActiveCustomer(customer);
  const jobId =
    kept ??
    (await insertJob(ctx, {
      customerId: customer._id,
      title: titleFromRequest(request),
      status: "lead",
      primaryContactId: await contactForRequest(
        ctx,
        customer,
        request,
        createdBy,
      ),
      siteAddress: optionalText(request.job.location),
      createdBy,
    }));
  await ctx.db.patch(request._id, { customerId: customer._id, jobId });
  return jobId;
}

/**
 * Save a quote request as a customer, and remember on the request which
 * customer it became. A request from a company saves the company, with the
 * person who wrote in as its contact.
 *
 * Idempotent: a request that already points at a live customer returns that
 * one rather than making a second. A same-name customer is never silently
 * merged or silently duplicated either: the mutation stops and reports the
 * match so the console can ask, because "Mike Reyes" who called in March and
 * "Mike Reyes" who called today are not reliably the same person. The operator
 * then either re-calls with that customer's id to link the two, or with
 * createAnyway to keep them apart.
 */
export const createCustomerFromQuote = mutation({
  args: {
    token: v.string(),
    id: v.id("quoteRequests"),
    /** Link the request to this existing customer instead of inserting one. */
    linkTo: v.optional(v.id("customers")),
    /** Insert a second customer under a name already in the book. */
    createAnyway: v.optional(v.boolean()),
  },
  returns: v.union(
    v.object({
      outcome: v.union(v.literal("linked"), v.literal("created")),
      customerId: v.id("customers"),
    }),
    /** No write happened. The console asks, then calls back with linkTo or
     * createAnyway. */
    v.object({
      outcome: v.literal("nameTaken"),
      customerId: v.id("customers"),
      customerName: v.string(),
    }),
  ),
  handler: async (ctx, { token, id, linkTo, createAnyway }) => {
    // Saving a request as a customer writes a customer, so it needs both.
    await requireAccess(ctx, token, "quotes.inbox");
    const { user } = await requireAccess(ctx, token, "businesses.write");
    const request = await ctx.db.get(id);
    if (!request) throw new Error("That quote request no longer exists");
    assertNotArchived(request, "quote request");

    // Already linked, and the customer is still there: nothing to do. This is
    // what makes a double-click or a replayed request harmless.
    if (request.customerId && (await ctx.db.get(request.customerId))) {
      return { outcome: "linked" as const, customerId: request.customerId };
    }

    if (linkTo !== undefined) {
      const chosen = await loadCustomer(ctx, linkTo);
      await openLeadJob(ctx, request, chosen, user._id);
      return { outcome: "linked" as const, customerId: chosen._id };
    }

    const company = optionalText(request.company);
    const name = company ?? request.name.trim();
    if (name === "") throw new Error("That request has no name to save");

    if (createAnyway !== true) {
      const named = await ctx.db
        .query("customers")
        .withIndex("by_name", (q) => q.eq("name", name))
        .collect();
      // An archived one can't be linked to until it is restored.
      const existing =
        named.find((customer) => customer.status !== "archived") ?? named[0];
      if (existing) {
        return {
          outcome: "nameTaken" as const,
          customerId: existing._id,
          customerName: customerName(existing),
        };
      }
    }

    // Where this customer came from, so the record carries its own provenance
    // even if the request is later cleared out.
    const notes = `From quote request ${request.requestId}`;
    const customer = await insertCustomer(
      ctx,
      company
        ? { kind: "company", name, notes }
        : {
            kind: "individual",
            name,
            notes,
            email: request.email,
            phone: request.phone,
          },
      user._id,
    );
    await openLeadJob(ctx, request, customer, user._id);
    return { outcome: "created" as const, customerId: customer._id };
  },
});

/**
 * Start the shop's quote for a request, seeded from the AI's estimate. It is a
 * draft: a person finishes it before it goes anywhere.
 *
 * The seeding rule: each estimate line {task, crew, hours} becomes one hourly
 * line, the task as the description, hours × crew as the quantity (two welders
 * for three hours is six billable hours), and the shop's labor rate as the
 * rate. Nothing else is copied: the estimate's dollar range is the model's own
 * arithmetic, shown beside the quote as a guide.
 *
 * A request with no usable draft still gets a quote, with no lines. An empty
 * one the operator prices by hand beats refusing and leaving them to start
 * over somewhere else.
 *
 * Also stamps the request "quoted", since this is the moment that
 * unambiguously means it has been dealt with.
 */
export const createQuote = mutation({
  args: { token: v.string(), id: v.id("quoteRequests") },
  returns: v.id("shopQuotes"),
  handler: async (ctx, { token, id }) => {
    const { user } = await requireAccess(ctx, token, "financials.write");
    await requireAccess(ctx, token, "quotes.inbox");
    const request = await ctx.db.get(id);
    if (!request) throw new Error("That quote request no longer exists");
    assertNotArchived(request, "quote request");

    // Idempotent for the same reason the customer mutation is.
    const already = await liveQuoteFor(ctx, id);
    if (already) return already._id;

    const customer = request.customerId
      ? await ctx.db.get(request.customerId)
      : null;
    if (!customer) throw new Error("Save this request as a customer first");
    // The job the request names is checked even when it is archived or another
    // customer's, since the request is about to be moved off it.
    if (request.jobId && (await ctx.db.get(request.jobId))) {
      await requireJobScope(ctx, token, request.jobId);
    }
    // Its job may have been deleted, or never made on an older request.
    const jobId = await openLeadJob(ctx, request, customer, user._id);

    const laborRate = await readLaborRate(ctx);
    // No rate set yet: seed the lines anyway at zero. The descriptions and
    // hours are the part that is tedious to retype; a rate is one field.
    const rateCents = laborRate === null ? 0 : Math.round(laborRate * 100);
    const quoteId = await insertShopQuote(ctx, {
      customerId: customer._id,
      jobId,
      requestId: id,
      lineItems: (readEstimate(request.estimate)?.lineItems ?? []).map(
        (line) => ({
          qty: usableQuantity(line.hours * line.crew),
          unit: "hr" as const,
          description: line.task.trim(),
          rateCents,
          taxable: true,
        }),
      ),
    });
    await ctx.db.patch(id, { status: "quoted" });
    return quoteId;
  },
});
