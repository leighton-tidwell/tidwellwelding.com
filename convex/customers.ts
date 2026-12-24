import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import { type Access, requireAccess } from "./lib/access";
import { isLive, seesArchived } from "./lib/archive";
import { writeAudit } from "./lib/audit";
import { assertSeen, keysOf } from "./lib/boxes";
import {
  changeOf,
  customerName,
  insertContact,
  insertCustomer,
  loadCustomer,
  optionalText,
  requireText,
  setPrimaryContact as setPrimary,
} from "./lib/customers";
import { isBilled } from "./lib/documentStatus";
import { amountsFor, totalsFor } from "./lib/financials";
import { shownName } from "./lib/names";
import { owedOn } from "./lib/overview";
import { quoteNoun } from "./lib/proposals";
import {
  reasonValidator,
  requireArchiveReason,
  requireReason,
} from "./lib/reason";

/**
 * Who the shop works for: a company with the people there, or one person.
 * Reading needs businesses.read and every change needs businesses.write.
 * Money goes through amountsFor, so nobody without financials.read gets a
 * dollar figure.
 */

async function loadContact(
  ctx: MutationCtx,
  id: Id<"contacts">,
): Promise<Doc<"contacts">> {
  const contact = await ctx.db.get(id);
  if (!contact) throw new Error("That contact no longer exists");
  return contact;
}

/** A contact about to be given a role at a customer. */
async function loadActiveContact(
  ctx: MutationCtx,
  customerId: Id<"customers">,
  id: Id<"contacts">,
): Promise<Doc<"contacts">> {
  const contact = await loadContact(ctx, id);
  if (contact.customerId !== customerId) {
    throw new Error("That contact belongs to another customer");
  }
  if (!contact.active) {
    throw new ConvexError("Reactivate that contact first.");
  }
  return contact;
}

/**
 * The customer's quotes, invoices and what they were billed, or nulls for a
 * caller without financials.read: hidden, not empty, so no amount, total or
 * number leaves the server for them. Voided invoices and archived records are
 * neither listed nor counted.
 */
async function moneyFor(
  ctx: QueryCtx,
  access: Access,
  customerId: Id<"customers">,
) {
  if (!access.permissions.has("financials.read")) {
    return {
      quotes: null,
      proposals: null,
      invoices: null,
      billedCents: null,
    };
  }
  const quoteDocs = (
    await ctx.db
      .query("shopQuotes")
      .withIndex("by_customer", (q) => q.eq("customerId", customerId))
      .order("desc")
      .collect()
  ).filter(isLive);
  const quoteRows = (noun: "quote" | "proposal") =>
    quoteDocs
      .filter((quote) => quoteNoun(quote) === noun)
      .map((quote) => ({
        _id: quote._id,
        number: quote.number,
        status: quote.status,
        issuedAt: quote.issuedAt,
        validUntil: quote.validUntil,
        amounts: amountsFor(access, quote),
      }));
  let billedCents = 0;
  const invoices = [];
  for (const invoice of await ctx.db
    .query("invoices")
    .withIndex("by_customer", (q) => q.eq("customerId", customerId))
    .order("desc")
    .collect()) {
    if (!isLive(invoice)) continue;
    const amounts = amountsFor(access, invoice);
    // A draft has not been billed yet.
    if (amounts && isBilled(invoice.status)) billedCents += amounts.totalCents;
    invoices.push({
      _id: invoice._id,
      number: invoice.number,
      status: invoice.status,
      issuedAt: invoice.issuedAt,
      dueAt: invoice.dueAt,
      amounts,
    });
  }
  return {
    quotes: quoteRows("quote"),
    proposals: quoteRows("proposal"),
    invoices,
    billedCents,
  };
}

/**
 * What each customer has been billed and not yet paid, and the earliest day any
 * of it is due. Null for a caller without financials.read. Whether it is late
 * is for the console to say: that changes at midnight with nothing written.
 */
async function owedByCustomer(ctx: QueryCtx, access: Access) {
  if (!access.permissions.has("financials.read")) return null;
  const owed = new Map<
    Id<"customers">,
    { cents: number; firstDueAt: number | null }
  >();
  // One pass over them, not a lookup for each customer.
  const sent = await ctx.db
    .query("invoices")
    .withIndex("by_status", (q) => q.eq("status", "sent"))
    .collect();
  for (const invoice of sent.filter(isLive)) {
    const cents = owedOn({
      status: invoice.status,
      totals: totalsFor(invoice),
    });
    if (cents === 0) continue;
    const so = owed.get(invoice.customerId);
    const due = [so?.firstDueAt, invoice.dueAt].filter((day) => day != null);
    owed.set(invoice.customerId, {
      cents: (so?.cents ?? 0) + cents,
      firstDueAt: due.length > 0 ? Math.min(...due) : null,
    });
  }
  return owed;
}

/** Jobs and packing slips, for a caller who may open any of them. */
async function workFor(
  ctx: QueryCtx,
  access: Access,
  customerId: Id<"customers">,
) {
  if (!access.permissions.has("jobs.read.all")) {
    return { jobs: null, packingSlips: null };
  }
  const jobs = await ctx.db
    .query("jobs")
    .withIndex("by_customer", (q) => q.eq("customerId", customerId))
    .order("desc")
    .collect();
  const slips = await ctx.db
    .query("packingSlips")
    .withIndex("by_customer", (q) => q.eq("customerId", customerId))
    .order("desc")
    .collect();
  const packingSlips = [];
  for (const slip of slips.filter(isLive)) {
    const invoice = slip.invoiceId ? await ctx.db.get(slip.invoiceId) : null;
    packingSlips.push({
      _id: slip._id,
      number: slip.number,
      shippedAt: slip.shippedAt,
      invoiced: invoice !== null && isLive(invoice),
    });
  }
  return {
    jobs: jobs.filter(isLive).map((job) => ({
      _id: job._id,
      number: job.number,
      title: job.title,
      status: job.status,
    })),
    packingSlips,
  };
}

export const list = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const access = await requireAccess(ctx, args.token, "businesses.read");
    const withArchived = seesArchived(access, "customer");
    const owed = await owedByCustomer(ctx, access);
    const rows = [];
    for (const customer of await ctx.db.query("customers").collect()) {
      if (customer.status === "archived" && !withArchived) continue;
      const primary = customer.primaryContactId
        ? await ctx.db.get(customer.primaryContactId)
        : null;
      rows.push({
        _id: customer._id,
        name: customerName(customer),
        kind: customer.kind,
        status: customer.status ?? "active",
        primaryContactId: customer.primaryContactId ?? null,
        contactName: primary?.name ?? null,
        email: primary?.email ?? customer.email ?? null,
        phone: primary?.phone ?? customer.phone ?? null,
        address: customer.address ?? null,
        owed:
          owed && (owed.get(customer._id) ?? { cents: 0, firstDueAt: null }),
      });
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** The people a new job, quote or invoice can be addressed to. */
export const activeContacts = query({
  args: { token: v.string(), customerId: v.id("customers") },
  handler: async (ctx, { token, customerId }) => {
    await requireAccess(ctx, token, "businesses.read");
    const contacts = await ctx.db
      .query("contacts")
      .withIndex("by_customer", (q) => q.eq("customerId", customerId))
      .collect();
    return contacts
      .filter((contact) => contact.active)
      .map((contact) => ({
        _id: contact._id,
        name: contact.name,
        title: contact.title ?? null,
      }));
  },
});

/** Everything the customer page shows, in one read. */
export const get = query({
  args: { token: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    const access = await requireAccess(ctx, args.token, "businesses.read");
    const id = ctx.db.normalizeId("customers", args.id);
    const customer = id && (await ctx.db.get(id));
    if (!customer) return null;

    const contacts = await ctx.db
      .query("contacts")
      .withIndex("by_customer", (q) => q.eq("customerId", customer._id))
      .collect();
    const nameOf = (id: Id<"contacts"> | undefined) =>
      id ? (contacts.find((c) => c._id === id)?.name ?? null) : null;

    const historyRows = await ctx.db
      .query("contactHistory")
      .withIndex("by_customer", (q) => q.eq("customerId", customer._id))
      .order("desc")
      .collect();
    const history = [];
    for (const row of historyRows) {
      const by = row.changedBy ? await ctx.db.get(row.changedBy) : null;
      history.push({
        _id: row._id,
        subjectType: row.subjectType,
        purpose: row.purpose ?? null,
        // Only for those who may open every job, like the job list below.
        jobNumber:
          row.jobId && access.permissions.has("jobs.read.all")
            ? ((await ctx.db.get(row.jobId))?.number ?? null)
            : null,
        changedAt: row.changedAt,
        from: row.fromName ?? nameOf(row.fromContactId),
        to: row.toName ?? nameOf(row.toContactId),
        changedBy: by ? shownName(by) : null,
      });
    }

    return {
      customer: {
        _id: customer._id,
        kind: customer.kind,
        name: customerName(customer),
        address: customer.address,
        email: customer.email,
        phone: customer.phone,
        notes: customer.notes,
        status: customer.status ?? "active",
        primaryContactId: customer.primaryContactId,
        billingContactId: customer.billingContactId,
      },
      contacts,
      history,
      ...(await moneyFor(ctx, access, customer._id)),
      ...(await workFor(ctx, access, customer._id)),
    };
  },
});

const contactFields = {
  name: v.string(),
  title: v.optional(v.string()),
  email: v.optional(v.string()),
  phone: v.optional(v.string()),
};

export const create = mutation({
  args: {
    token: v.string(),
    customer: v.union(
      v.object({
        kind: v.literal("company"),
        name: v.string(),
        address: v.optional(v.string()),
        notes: v.optional(v.string()),
        contact: v.optional(v.object(contactFields)),
      }),
      v.object({
        kind: v.literal("individual"),
        name: v.string(),
        address: v.optional(v.string()),
        notes: v.optional(v.string()),
        email: v.optional(v.string()),
        phone: v.optional(v.string()),
      }),
    ),
  },
  returns: v.id("customers"),
  handler: async (ctx, { token, customer }) => {
    const { user } = await requireAccess(ctx, token, "businesses.write");
    return (await insertCustomer(ctx, customer, user._id))._id;
  },
});

const customerBoxes = {
  name: v.optional(v.string()),
  address: v.optional(v.string()),
  email: v.optional(v.string()),
  phone: v.optional(v.string()),
  notes: v.optional(v.string()),
};

export const update = mutation({
  args: {
    token: v.string(),
    id: v.id("customers"),
    ...customerBoxes,
    /** What the boxes sent said before they were changed. */
    were: v.optional(v.object(customerBoxes)),
    status: v.optional(v.union(v.literal("active"), v.literal("archived"))),
    /** Needed when the status changes, as in archive.set. */
    reason: v.optional(reasonValidator),
  },
  handler: async (ctx, { token, id, were, reason, ...fields }) => {
    const { user } = await requireAccess(ctx, token, "businesses.write");
    const customer = await loadCustomer(ctx, id);
    assertSeen(keysOf(customerBoxes), customer, fields, were);
    // Only fields actually supplied are touched; omitting a field leaves it be.
    const patch: Partial<Doc<"customers">> = { updatedAt: Date.now() };
    if (fields.name !== undefined)
      patch.name = requireText(fields.name, "name");
    if (fields.status !== undefined) patch.status = fields.status;
    for (const key of ["address", "email", "phone", "notes"] as const) {
      if (fields[key] !== undefined) patch[key] = optionalText(fields[key]);
    }
    const before = customer.status ?? "active";
    const after = fields.status ?? before;
    if (after !== before) {
      const archived = after === "archived";
      await writeAudit(ctx, {
        actorId: user._id,
        action: `customer.${archived ? "archive" : "restore"}`,
        recordId: id,
        before: { status: before },
        after: { status: after },
        reason: archived
          ? requireArchiveReason(reason)
          : requireReason(reason, "you are restoring them"),
      });
    }
    await ctx.db.patch(id, patch);
  },
});

export const addContact = mutation({
  args: {
    token: v.string(),
    customerId: v.id("customers"),
    ...contactFields,
    makePrimary: v.optional(v.boolean()),
  },
  returns: v.id("contacts"),
  handler: async (ctx, { token, customerId, makePrimary, ...contact }) => {
    const { user } = await requireAccess(ctx, token, "businesses.write");
    const customer = await loadCustomer(ctx, customerId);
    if (customer.kind === "individual") {
      throw new ConvexError("Only a company has contacts.");
    }
    const contactId = await insertContact(ctx, customerId, contact);
    // A company with nobody on file takes its first contact as primary.
    if (makePrimary || customer.primaryContactId === undefined) {
      await setPrimary(ctx, customer, contactId, user._id);
    }
    return contactId;
  },
});

/** Sends the customer's invoices to this person, or to the job's contact again.
 * Somebody else may have picked another person meanwhile. Taking this one off
 * leaves that alone, and putting this one on is refused until it was seen. */
async function setBilling(
  ctx: MutationCtx,
  contact: Doc<"contacts">,
  { on, was }: { on: boolean; was: Id<"contacts"> | null },
  changedBy: Id<"adminUsers">,
) {
  const customer = await loadCustomer(ctx, contact.customerId);
  const now = customer.billingContactId ?? null;
  if (on === (now === contact._id)) return;
  if (on) {
    if (!contact.active) {
      throw new ConvexError(
        "Not saved. Someone else has just deactivated this contact, so they can't be sent invoices.",
      );
    }
    if (now !== was) {
      throw new ConvexError(
        "Not saved. Someone else has just changed who gets the invoices. Check that, then save again.",
      );
    }
  }
  const changedAt = Date.now();
  const billingContactId = on ? contact._id : undefined;
  await ctx.db.insert("contactHistory", {
    subjectType: "customer",
    purpose: "invoice",
    customerId: customer._id,
    ...(await changeOf(ctx, customer.billingContactId, billingContactId)),
    changedBy,
    changedAt,
  });
  await ctx.db.patch(customer._id, { billingContactId, updatedAt: changedAt });
}

const contactBoxes = { ...contactFields, name: v.optional(v.string()) };

export const updateContact = mutation({
  args: {
    token: v.string(),
    id: v.id("contacts"),
    ...contactBoxes,
    /** What the boxes sent said before they were changed. */
    were: v.optional(v.object(contactBoxes)),
    /** Whether the invoices go to this person, when that was changed. `was` is
     * who the page showed them going to. */
    billing: v.optional(
      v.object({
        on: v.boolean(),
        was: v.union(v.id("contacts"), v.null()),
      }),
    ),
  },
  handler: async (ctx, { token, id, were, billing, ...fields }) => {
    const { user } = await requireAccess(ctx, token, "businesses.write");
    const contact = await loadContact(ctx, id);
    assertSeen(keysOf(contactBoxes), contact, fields, were);
    const patch: Partial<Doc<"contacts">> = { updatedAt: Date.now() };
    if (fields.name !== undefined)
      patch.name = requireText(fields.name, "contact name");
    for (const key of ["title", "email", "phone"] as const) {
      if (fields[key] !== undefined) patch[key] = optionalText(fields[key]);
    }
    await ctx.db.patch(id, patch);
    // After it, so the history gets the name this save gives them.
    if (billing) await setBilling(ctx, contact, billing, user._id);
  },
});

export const setContactActive = mutation({
  args: { token: v.string(), id: v.id("contacts"), active: v.boolean() },
  handler: async (ctx, args) => {
    await requireAccess(ctx, args.token, "businesses.write");
    const contact = await loadContact(ctx, args.id);
    const customer = await ctx.db.get(contact.customerId);
    if (!args.active && customer?.primaryContactId === contact._id) {
      throw new ConvexError(
        "Make someone else primary before deactivating this contact.",
      );
    }
    if (!args.active && customer?.billingContactId === contact._id) {
      throw new ConvexError(
        "Send invoices to someone else before deactivating this contact.",
      );
    }
    await ctx.db.patch(args.id, {
      active: args.active,
      updatedAt: Date.now(),
    });
  },
});

export const setPrimaryContact = mutation({
  args: {
    token: v.string(),
    customerId: v.id("customers"),
    contactId: v.id("contacts"),
  },
  handler: async (ctx, { token, customerId, contactId }) => {
    const { user } = await requireAccess(ctx, token, "businesses.write");
    const customer = await loadCustomer(ctx, customerId);
    const contact = await loadActiveContact(ctx, customerId, contactId);
    await setPrimary(ctx, customer, contact._id, user._id);
  },
});
